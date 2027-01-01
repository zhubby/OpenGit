// [INPUT]: 双版本协议矩阵与真实服务进程、按历史迁移还原索引的隔离旧版数据卷、Git 客户端和生成的 gRPC 客户端
// [OUTPUT]: 端到端本人语言偏好、账号邮箱、站点工号与邮箱映射、密码与身份、密钥轮换、镜像导出、客户端和服务端 Webhook、代码与符号检索及跨仓基准、Issue 关联、跨仓项目、知识协作、仓库导入授权、TLS 导入进程、历史导入、动态系统配置、资源文件的本地磁盘与对象存储、部署端口与证书切换、并发事务、合并队列、在线备份、指标监听与导出、负载、大仓库传输与重启回读、巡检与回收、评审及版本历史、发布、单仓与换机恢复验证
// [POS]: 只访问回环地址和测试自建目录
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use opengit_proto::api::{open_git_client::OpenGitClient, *};
use std::{
    env, fs,
    io::{BufRead, BufReader},
    path::Path,
    process::{Child, Command, Stdio},
};
use tonic::{Code, Request, transport::Channel};
const SERVER: &str = env!("CARGO_BIN_EXE_opengit");
const HELPER: &str = env!("CARGO_BIN_EXE_git-remote-opengit");
const SECRET: &str = "integration-only-bootstrap-random-000";
type Client = OpenGitClient<Channel>;
struct Server(Child, String);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
async fn start(root: &Path) -> (Server, Client) {
    let (server, client, _) = launch(root, false).await;
    (server, client)
}
// 仅在临时服务停机后构造旧版本。外部数据库必须与本次测试卷匹配。
async fn prepare_legacy_volume(root: &Path, version: u32, revert: &str) {
    // 格式 35 重建过文档表。还原旧约束和主键名，避免 PostgreSQL 重跑升级时撞名。
    let revert = if (25..35).contains(&version) {
        let blob_index = if version >= 26 {
            "CREATE INDEX search_documents_blob ON search_documents(repo,revision,oid) WHERE kind='code';"
        } else {
            ""
        };
        let documents = include_str!("../crates/core/src/search_index_knowledge.sql");
        format!("{revert}\n{documents}\n{blob_index}")
    } else {
        revert.to_owned()
    };
    if root.join("postgres.id").exists() {
        let (db, connection) = tokio_postgres::connect(
            &env::var("OPENGIT_DATABASE_URL").unwrap(),
            tokio_postgres::NoTls,
        )
        .await
        .unwrap();
        tokio::spawn(async move { connection.await.unwrap() });
        let volume: String = db
            .query_one("SELECT value FROM settings WHERE key='volume'", &[])
            .await
            .unwrap()
            .get(0);
        assert_eq!(
            volume,
            fs::read_to_string(root.join("postgres.id")).unwrap()
        );
        db.batch_execute(&format!(
            "{revert} UPDATE settings SET value='{version}' WHERE key='version';"
        ))
        .await
        .unwrap();
    } else {
        rusqlite::Connection::open(root.join("meta.db"))
            .unwrap()
            .execute_batch(&format!("{revert} PRAGMA user_version={version};"))
            .unwrap();
    }
}
fn restored_database(command: &mut Command) {
    if let Some(url) = env::var_os("OPENGIT_TEST_RESTORE_URL") {
        command.env_remove("OPENGIT_DATABASE_URL_FILE");
        if url.is_empty() {
            command
                .env("OPENGIT_DATABASE", "sqlite")
                .env_remove("OPENGIT_DATABASE_URL");
        } else {
            command
                .env("OPENGIT_DATABASE", "postgres")
                .env("OPENGIT_DATABASE_URL", url);
        }
    }
}
async fn launch(root: &Path, native: bool) -> (Server, Client, Vec<String>) {
    launch_with_intervals(root, native, 0, 0).await
}
async fn launch_with_intervals(
    root: &Path,
    native: bool,
    verify: u64,
    gc: u64,
) -> (Server, Client, Vec<String>) {
    launch_configured(root, native, verify, gc, None).await
}
async fn launch_configured(
    root: &Path,
    native: bool,
    verify: u64,
    gc: u64,
    backups: Option<&Path>,
) -> (Server, Client, Vec<String>) {
    let mut command = Command::new(SERVER);
    command
        .env_remove("OPENGIT_BACKUP_DIR")
        .env_remove("OPENGIT_METRICS_LISTEN");
    if let Some(dir) = backups {
        command.env("OPENGIT_BACKUP_DIR", dir);
    }
    command
        .env("OPENGIT_VERIFY_INTERVAL_SECONDS", verify.to_string())
        .env("OPENGIT_GC_INTERVAL_SECONDS", gc.to_string());
    if native {
        command
            .env("OPENGIT_GIT_HTTP_LISTEN", "127.0.0.1:0")
            .env("OPENGIT_GIT_SSH_LISTEN", "127.0.0.1:0");
    }
    if root.ends_with("restore") {
        restored_database(&mut command);
    }
    spawn_server(root, command).await
}
async fn spawn_server(root: &Path, mut command: Command) -> (Server, Client, Vec<String>) {
    let mut child = command
        .env("PATH", "")
        .env("OPENGIT_BOOTSTRAP", SECRET)
        .env("OPENGIT_DATA", root)
        .env("OPENGIT_LISTEN", "127.0.0.1:0")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let host = line.split_whitespace().nth(1).unwrap().to_string();
    let client = Client::connect(format!("http://{host}")).await.unwrap();
    let addresses = line
        .split_whitespace()
        .skip(2)
        .map(|v| v.split_once('=').unwrap().1.to_owned())
        .collect();
    (Server(child, host), client, addresses)
}
fn req<T>(token: &str, value: T) -> Request<T> {
    let mut r = Request::new(value);
    r.metadata_mut()
        .insert("authorization", format!("Bearer {token}").parse().unwrap());
    r
}
macro_rules! call {
    ($c:ident,$u:expr,$op:ident,$v:expr) => {
        $c.$op(req($u, $v)).await.unwrap().into_inner()
    };
}
async fn activate(client: &mut Client) -> String {
    client
        .activate(Signup {
            login: "alice".into(),
            email: "alice@example.com".into(),
            secret: SECRET.into(),
        })
        .await
        .unwrap()
        .into_inner()
        .token
}
async fn invite(c: &mut Client, a: &str) -> String {
    let v = call!(
        c,
        a,
        invite,
        Login {
            login: "bob".into()
        }
    );
    c.accept_invite(Signup {
        login: v.id,
        email: "bob@example.com".into(),
        secret: v.token,
    })
    .await
    .unwrap()
    .into_inner()
    .token
}
fn git(dir: &Path, host: &str, token: &str, args: &[&str], success: bool) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("OPENGIT_TOKEN", token)
        .env("OPENGIT_HOST", host)
        .env("OPENGIT_PLAINTEXT", "1")
        .env(
            "PATH",
            format!(
                "{}:{}",
                Path::new(HELPER).parent().unwrap().display(),
                env::var("PATH").unwrap()
            ),
        )
        .args(["-c", "user.name=Test", "-c", "user.email=alice@example.com"])
        .args(args)
        .output()
        .unwrap();
    assert_eq!(
        out.status.success(),
        success,
        "{args:?} {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().into()
}
#[tokio::test]
async fn actual_git() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (server, mut c) = start(&root.join("data")).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let host = &server.1;
    let url = format!("opengit://{host}/alice/demo");
    let g = |args: &[&str]| git(root, host, &a, args, true);
    g(&["init", "-b", "main", "src"]);
    fs::write(root.join("src/file"), "first").unwrap();
    g(&["-C", "src", "add", "."]);
    g(&["-C", "src", "commit", "-m", "first"]);
    g(&["-C", "src", "push", &url, "main"]);
    g(&["clone", &url, "dst"]);
    assert_eq!(fs::read(root.join("dst/file")).unwrap(), b"first");
    git(root, host, &b, &["ls-remote", &url], false);
    g(&["-C", "src", "commit", "--allow-empty", "-m", "next"]);
    g(&["-C", "src", "push", &url, "main"]);
    g(&["-C", "dst", "fetch"]);
    assert_eq!(
        g(&["-C", "dst", "rev-parse", "origin/main"]),
        g(&["-C", "src", "rev-parse", "HEAD"])
    );
    call!(
        c,
        &a,
        set_rules,
        Rules {
            repo: r.id.clone(),
            require_mr: true,
            ..Default::default()
        }
    );
    g(&["-C", "src", "commit", "--allow-empty", "-m", "blocked"]);
    git(root, host, &a, &["-C", "src", "push", &url, "main"], false);
    g(&["-C", "src", "push", &url, "HEAD:refs/heads/topic"]);
    let ev = call!(
        c,
        &a,
        list_events,
        EventQuery {
            repo: r.id,
            ..Default::default()
        }
    );
    assert_eq!(ev.events.iter().filter(|v| v.action == "push").count(), 3);
    // 外部钩子目录即使被创建或替换，也无法绕过内置策略。
    let hooks = root.join("data/hooks");
    assert!(!hooks.exists());
    fs::create_dir(&hooks).unwrap();
    std::os::unix::fs::symlink("/bin/true", hooks.join("pre-receive")).unwrap();
    git(root, host, &a, &["-C", "src", "push", &url, "main"], false);
    assert_eq!(
        g(&["-C", "dst", "rev-parse", "origin/main"]),
        g(&["ls-remote", &url, "main"])
            .split_whitespace()
            .next()
            .unwrap()
    );
}

#[tokio::test]
async fn team_release_restore() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (server, mut c) = start(&root).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let org = call!(
        c,
        &a,
        create_organization,
        Org {
            name: "org".into(),
            ..Default::default()
        }
    );
    let mut m = Member {
        login: "bob".into(),
        org: org.name.clone(),
        role: "member".into(),
        ..Default::default()
    };
    call!(c, &a, set_member, m.clone());
    m.team = "dev".into();
    call!(c, &a, set_team_member, m.clone());
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            owner: org.name,
            name: "app".into(),
            readme: true,
            ..Default::default()
        }
    );
    let k = r.id;
    let repo = Repo { repo: k.clone() };
    assert_eq!(
        c.get_repository(req(&b, repo.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    call!(
        c,
        &a,
        set_collaborator,
        Grant {
            repo: k.clone(),
            team: m.team.clone(),
            role: 3,
            ..Default::default()
        }
    );
    assert_eq!(call!(c, &b, get_repository, repo.clone()).role, 3);
    let ci = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: k.clone(),
            role: 1,
            service: true,
            ..Default::default()
        }
    );
    call!(
        c,
        &a,
        set_rules,
        Rules {
            repo: k.clone(),
            approvals: 1,
            checks: vec![format!("{}/build", ci.id)],
            resolve_threads: true,
            ..Default::default()
        }
    );
    let label = call!(
        c,
        &a,
        put_label,
        Label {
            repo: k.clone(),
            name: "bug".into(),
            ..Default::default()
        }
    );
    let mut request = req(
        &b,
        NewItem {
            repo: k.clone(),
            title: "修复下载错误".into(),
            labels: vec![label.name],
            ..Default::default()
        },
    );
    request
        .metadata_mut()
        .insert("idempotency-key", "a".parse().unwrap());
    let mut retry = req(&b, request.get_ref().clone());
    *retry.metadata_mut() = request.metadata().clone();
    let issue = c.create_issue(retry).await.unwrap().into_inner();
    assert_eq!(issue, c.create_issue(request).await.unwrap().into_inner());
    assert_eq!(
        call!(
            c,
            &a,
            list_items,
            Filter {
                repo: k.clone(),
                query: "下载错误".into(),
                ..Default::default()
            }
        )
        .items
        .len(),
        1
    );
    let base = call!(
        c,
        &b,
        change_ref,
        RefChange {
            repo: k.clone(),
            name: "refs/heads/fix".into(),
            target: "main".into(),
            ..Default::default()
        }
    )
    .oid;
    let mut patch = FileChange {
        repo: k.clone(),
        branch: "main".into(),
        expected: base.clone(),
        message: "fix".into(),
        content: b"ok".to_vec(),
        path: "a.txt".into(),
        ..Default::default()
    };
    assert!(c.commit_file(req(&b, patch.clone())).await.is_err());
    patch.branch = "fix".into();
    let head = call!(c, &b, commit_file, patch).oid;
    let mr = call!(
        c,
        &b,
        create_merge_request,
        NewItem {
            repo: k.clone(),
            head: "fix".into(),
            base: "main".into(),
            title: "fix".into(),
            reviewers: vec!["alice".into()],
            closes: vec![issue.number],
            ..Default::default()
        }
    );
    assert_eq!(mr.number, 2);
    let key = ItemKey {
        repo: k.clone(),
        number: mr.number,
    };
    let vote = Decision {
        repo: k.clone(),
        number: 2,
        head: head.clone(),
        verdict: "approve".into(),
        ..Default::default()
    };
    assert_eq!(
        c.review(req(&b, vote.clone())).await.unwrap_err().code(),
        Code::PermissionDenied
    );
    call!(c, &a, review, vote);
    let mut thread = call!(
        c,
        &a,
        comment,
        Discussion {
            repo: k.clone(),
            number: 2,
            body: "@bob check".into(),
            path: "a.txt".into(),
            line: 1,
            oid: head.clone(),
            ..Default::default()
        }
    );
    assert!(!call!(c, &a, merge_status, key.clone()).reasons.is_empty());
    thread.resolve = Some(true);
    call!(c, &b, comment, thread);
    let check = Check {
        repo: k.clone(),
        name: "build".into(),
        run: 1,
        oid: head.clone(),
        status: "success".into(),
        ..Default::default()
    };
    assert!(c.report_check(req(&b, check.clone())).await.is_err());
    call!(c, &ci.token, report_check, check);
    assert!(call!(c, &a, merge_status, key).reasons.is_empty());
    let merged = call!(
        c,
        &a,
        merge,
        MergeSpec {
            repo: k.clone(),
            number: 2,
            head,
            base,
            squash: false
        }
    );
    assert_eq!(
        call!(
            c,
            &a,
            get_item,
            ItemKey {
                repo: k.clone(),
                number: 1
            }
        )
        .state,
        "closed"
    );
    let mut release = call!(
        c,
        &a,
        create_release,
        Release {
            repo: k.clone(),
            tag: "v1".into(),
            draft: true,
            ..Default::default()
        }
    );
    let asset = Asset {
        repo: k.clone(),
        tag: "v1".into(),
        name: "file".into(),
        size: 4,
        ..Default::default()
    };
    let frames = tokio_stream::iter([
        Chunk {
            meta: Some(asset),
            data: vec![],
        },
        Chunk {
            data: b"demo".to_vec(),
            meta: None,
        },
    ]);
    call!(c, &a, upload, frames);
    release.draft = false;
    let release = call!(c, &a, update_release, release);
    assert_eq!(release.oid, merged.merged_oid);
    let asset = AssetKey {
        repo: k.clone(),
        tag: "v1".into(),
        name: "file".into(),
    };
    let mut stream = call!(c, &b, download, asset.clone());
    assert_eq!(stream.message().await.unwrap().unwrap().data, b"demo");
    assert!(
        !call!(c, &b, list_notifications, Inbox::default())
            .notifications
            .is_empty()
    );
    m.role = "remove".into();
    m.team.clear();
    call!(c, &a, set_member, m);
    assert!(c.get_repository(req(&b, repo.clone())).await.is_err());
    assert!(
        call!(c, &b, list_notifications, Inbox::default())
            .notifications
            .is_empty()
    );
    drop(c);
    drop(server);
    let backup = tmp.path().join("backup");
    let dest = tmp.path().join("restore");
    for (op, path) in [("backup", &root), ("restore", &dest), ("verify", &dest)] {
        let mut cmd = Command::new(SERVER);
        if path == &dest {
            restored_database(&mut cmd);
        }
        assert!(
            cmd.env("OPENGIT_DATA", path)
                .env("OPENGIT_RECOVERY_TOKEN", SECRET)
                .arg(op)
                .arg(&backup)
                .status()
                .unwrap()
                .success(),
            "{op}"
        );
    }
    let (_server, mut client) = start(&dest).await;
    assert_eq!(
        client
            .get_repository(req(&a, repo))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    let mut data = call!(client, SECRET, download, asset);
    assert_eq!(data.message().await.unwrap().unwrap().data, b"demo");
}

#[path = "scenarios/account_email.rs"]
mod account_email;
#[path = "scenarios/backup.rs"]
mod backup;
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "scenarios/budget.rs"]
mod budget;
#[path = "scenarios/client.rs"]
mod client;
#[path = "scenarios/concurrency.rs"]
mod concurrency;
#[path = "scenarios/discovery.rs"]
mod discovery;
#[path = "scenarios/embedded.rs"]
mod embedded;
#[path = "scenarios/failures.rs"]
mod failures;
#[path = "scenarios/forum.rs"]
mod forum;
#[path = "scenarios/history.rs"]
mod history;
#[path = "scenarios/hosting.rs"]
mod hosting;
#[path = "scenarios/import_grants.rs"]
mod import_grants;
#[path = "scenarios/import_transport.rs"]
mod import_transport;
#[path = "scenarios/lfs.rs"]
mod lfs;
#[path = "scenarios/load.rs"]
mod load;
#[path = "scenarios/native.rs"]
mod native;
#[path = "scenarios/object_storage.rs"]
mod object_storage;
#[path = "scenarios/og.rs"]
mod og;
#[path = "scenarios/org.rs"]
mod org;
#[path = "scenarios/passwords.rs"]
mod passwords;
#[path = "scenarios/path_policy.rs"]
mod path_policy;
#[path = "scenarios/policy.rs"]
mod policy;
#[path = "scenarios/protocol_matrix.rs"]
mod protocol_matrix;
#[path = "scenarios/relations.rs"]
mod relations;
#[path = "scenarios/reviews.rs"]
mod reviews;
#[path = "scenarios/search_load.rs"]
mod search_load;
#[path = "scenarios/search_symbols.rs"]
mod search_symbols;
#[path = "scenarios/site_employee.rs"]
mod site_employee;
#[path = "scenarios/site_users.rs"]
mod site_users;
#[path = "scenarios/wiki.rs"]
mod wiki;

#[path = "scenarios/contribution.rs"]
mod contribution;
#[path = "scenarios/hooks.rs"]
mod hooks;
#[path = "scenarios/mirrors.rs"]
mod mirrors;
#[path = "scenarios/projects.rs"]
mod projects;
#[path = "scenarios/queue.rs"]
mod queue;
#[path = "scenarios/webhooks.rs"]
mod webhooks;

#[path = "scenarios/deployment_network.rs"]
mod deployment_network;
#[path = "scenarios/maintenance_settings.rs"]
mod maintenance_settings;
#[path = "scenarios/metrics.rs"]
mod metrics;
#[path = "scenarios/restore_repo.rs"]
mod restore_repo;
#[path = "scenarios/system_settings.rs"]
mod system_settings;
#[path = "scenarios/upkeep.rs"]
mod upkeep;

#[path = "scenarios/user_preferences.rs"]
mod user_preferences;
