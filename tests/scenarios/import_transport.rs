// [INPUT]: 回环 TLS 服务、独立导入进程、测试账号邮箱、临时 CA 和仅当前用例有效的凭据
// [OUTPUT]: HTTPS 预检、历史 LFS 缺失后的同任务重试和撤权、下载和补传、受限原子发布、独立克隆、冲突和清理验收
// [POS]: 以本机 OpenGit 模拟登记的私有 GitLab Git 与 LFS 端点，不连接公网或使用用户凭据
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::{Value, json};
use std::{io::Write, os::unix::net::UnixStream, time::Duration};

const WORKER: &str = env!("CARGO_BIN_EXE_opengit-import");
const ID: &str = "0123456789abcdef0123456789abcdef";
const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

async fn tls(root: &Path) -> (Server, Client, String) {
    let certs = root.join("tls");
    assert!(
        Command::new("sh")
            .arg("deploy/init-local.sh")
            .arg(&certs)
            .status()
            .unwrap()
            .success()
    );
    let mut child = Command::new(SERVER)
        .env("PATH", "")
        .env("OPENGIT_BOOTSTRAP", SECRET)
        .env("OPENGIT_DATA", root.join("data"))
        .env("OPENGIT_CERT", certs.join("tls.crt"))
        .env("OPENGIT_KEY", certs.join("tls.key"))
        .env("OPENGIT_LISTEN", "127.0.0.1:0")
        .env("OPENGIT_GIT_HTTP_LISTEN", "127.0.0.1:0")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let addr = line.split_whitespace().nth(1).unwrap().to_owned();
    let server = Server(child, addr.clone());
    let origin = format!(
        "https://{}",
        line.split_whitespace()
            .nth(2)
            .unwrap()
            .strip_prefix("http=")
            .unwrap()
    );
    let channel = opengit_remote::client::Server {
        host: addr,
        ca: Some(certs.join("ca.crt")),
        plaintext: false,
    }
    .connect()
    .await
    .unwrap();
    (server, Client::new(channel), origin)
}

fn worker(root: &Path, host: &str, origin: &str) -> Server {
    let ca = root.join("tls/ca.crt");
    let mut child = Command::new(WORKER)
        .env_clear()
        .env("PATH", env::var_os("PATH").unwrap())
        .env("OPENGIT_GRPC_TARGET", host)
        .env("OPENGIT_GRPC_CA_FILE", &ca)
        .env("WEB_IMPORT_GITLAB_CA", &ca)
        .env("WEB_IMPORT_LFS_ORIGIN", origin)
        .env("WEB_IMPORT_DIR", root.join("jobs"))
        .env("WEB_IMPORT_SOCKET", root.join("import.sock"))
        .spawn()
        .unwrap();
    for _ in 0..200 {
        if root.join("import.sock").exists() {
            return Server(child, String::new());
        }
        assert!(child.try_wait().unwrap().is_none());
        std::thread::sleep(Duration::from_millis(25));
    }
    let _ = child.kill();
    let _ = child.wait();
    panic!("worker timeout")
}

fn execute(root: &Path, request: &Value) -> Value {
    let mut stream = UnixStream::connect(root.join("import.sock")).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(45)))
        .unwrap();
    writeln!(stream, "{request}").unwrap();
    let mut reply = String::new();
    BufReader::new(stream).read_line(&mut reply).unwrap();
    serde_json::from_str(&reply).unwrap()
}

fn lfs_request(root: &Path, token: &str, repo: &str, upload: bool) -> Vec<u8> {
    let mut cmd = Command::new("curl");
    cmd.args([
        "-q",
        "--config",
        "-",
        "--noproxy",
        "*",
        "--fail",
        "--silent",
        "--max-time",
        "15",
        "--cacert",
    ])
    .arg(root.join("tls/ca.crt"))
    .arg(format!("{repo}/info/lfs/objects/{ABC}"))
    .stdin(Stdio::piped())
    .stdout(Stdio::piped());
    if upload {
        cmd.args(["--request", "PUT", "--data-binary", "abc"]);
    }
    let mut curl = cmd.spawn().unwrap();
    writeln!(curl.stdin.take().unwrap(), "user = \"oauth2:{token}\"").unwrap();
    let output = curl.wait_with_output().unwrap();
    assert!(output.status.success());
    output.stdout
}

#[tokio::test]
async fn tls_worker_git_and_lfs() {
    let tmp = tempfile::tempdir_in("/tmp").unwrap();
    let root = tmp.path();
    let (server, mut c, origin) = tls(root).await;
    let actor = c
        .activate(Signup {
            login: "oauth2".into(),
            email: "oauth2@example.com".into(),
            secret: SECRET.into(),
        })
        .await
        .unwrap()
        .into_inner()
        .token;
    let src = call!(
        c,
        &actor,
        create_repository,
        NewRepo {
            name: "src".into(),
            branch: "trunk".into(),
            ..Default::default()
        }
    );
    let reader = call!(
        c,
        &actor,
        mint_token,
        TokenSpec {
            repo: src.id.clone(),
            role: 1,
            ..Default::default()
        }
    );
    let host = &server.1;
    let source = format!("{origin}/oauth2/src.git");
    let destination = format!("{origin}/oauth2/dest.git");
    let mut process = worker(root, host, &origin);
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .current_dir(root)
            .env_clear()
            .env(
                "PATH",
                format!(
                    "{}:{}",
                    Path::new(HELPER).parent().unwrap().display(),
                    env::var("PATH").unwrap()
                ),
            )
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("OPENGIT_HOST", host)
            .env("OPENGIT_CA", root.join("tls/ca.crt"))
            .env("OPENGIT_TOKEN", &actor)
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=oauth2@example.com",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{args:?} {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    git(&["init", "-b", "trunk", "work"]);
    let pointer = format!("version https://git-lfs.github.com/spec/v1\noid sha256:{ABC}\nsize 3\n");
    fs::write(root.join("work/old"), &pointer).unwrap();
    git(&["-C", "work", "add", "old"]);
    git(&["-C", "work", "commit", "-m", "initial LFS"]);
    git(&["-C", "work", "rm", "old"]);
    git(&["-C", "work", "commit", "-m", "remove LFS"]);
    git(&["-C", "work", "branch", "release/v1"]);
    git(&["-C", "work", "tag", "-a", "v1", "-m", "tag"]);
    git(&["-C", "work", "tag", "light"]);
    git(&["-C", "work", "notes", "add", "-m", "metadata"]);
    let to = |repo: &str| format!("opengit://{host}/{repo}");
    git(&[
        "-C",
        "work",
        "push",
        "--atomic",
        &to(&src.id),
        "trunk",
        "release/v1",
        "--tags",
        "refs/notes/commits",
    ]);
    let preview = json!({"action":"preview","id":ID,"source":source,"instance":origin,"provider":"gitlab-self-managed","token":reader.token});
    assert_eq!(execute(root, &preview)["error"], "LFS_MISSING");
    let cached = || {
        fs::read_dir(root.join("jobs"))
            .unwrap()
            .flatten()
            .filter(|f| f.file_name().to_string_lossy().starts_with("retry-"))
            .count()
    };
    assert_eq!(cached(), 1);
    assert!(!root.join("jobs").join(ID).exists());
    // 同一个令牌在来源撤权后，不能用缓存越过新的权限检查。
    call!(c, &actor, revoke_token, Key { id: reader.id });
    assert_eq!(execute(root, &preview)["error"], "SOURCE_UNAVAILABLE");
    assert_eq!(cached(), 0);
    let reader = call!(
        c,
        &actor,
        mint_token,
        TokenSpec {
            repo: src.id.clone(),
            role: 1,
            ..Default::default()
        }
    );
    let mut preview = preview;
    preview["token"] = json!(reader.token);
    assert_eq!(execute(root, &preview)["error"], "LFS_MISSING");
    assert_eq!(cached(), 1);
    lfs_request(root, &actor, &source, true);
    let checked = execute(root, &preview);
    assert_eq!(checked["ok"], true, "{checked}");
    assert_eq!(cached(), 0);
    let value = &checked["data"];
    assert_eq!(value["branch"], "trunk");
    assert_eq!(value["branches"], 2);
    assert_eq!(value["tags"], 2);
    assert_eq!(value["notes"], 1);
    assert_eq!(value["lfs"], json!([{"oid":ABC,"size":"3"}]));
    let job = root.join("jobs").join(ID);
    let bare = job.join("repo.git");
    for path in [
        job.join("snapshot.json"),
        bare.join("config"),
        bare.join("FETCH_HEAD"),
    ] {
        let data = fs::read_to_string(path).unwrap();
        assert!(!data.contains(&reader.token) && !data.contains(&actor));
    }
    call!(c, &actor, revoke_token, Key { id: reader.id });
    let dst = call!(
        c,
        &actor,
        create_repository,
        NewRepo {
            name: "dest".into(),
            branch: "trunk".into(),
            ..Default::default()
        }
    );
    let spec = RepositoryImportRequest {
        repo: dst.id.clone(),
        version: dst.version,
        branch: dst.branch.clone(),
        task: ID.into(),
        refs_digest: value["digest"].as_str().unwrap().into(),
        lfs: vec![ImportLfsObject {
            oid: ABC.into(),
            size: 3,
        }],
        ..Default::default()
    };
    let grant = call!(c, &actor, authorize_repository_import, spec.clone());
    let mut request = json!({"id":ID,"action":"publish","repo":dst.id,"version":dst.version.to_string(),"grant":grant.token,"owner":"oauth2","name":"dest","login":"oauth2","branch":"trunk","digest":value["digest"],"source":source});
    let cache = bare.join("import-lfs").join(ABC);
    assert_eq!(fs::read(&cache).unwrap(), b"abc");
    fs::write(&cache, b"xyz").unwrap();
    assert_eq!(execute(root, &request)["error"], "LFS_CACHE_MISSING");
    assert!(git(&["ls-remote", &to(&dst.id)]).is_empty());
    fs::write(&cache, b"abc").unwrap();
    let published = execute(root, &request);
    assert_eq!(published["data"]["state"], "match", "{published}");
    assert_eq!(execute(root, &request)["data"]["state"], "match");
    assert_eq!(lfs_request(root, &actor, &destination, false), b"abc");
    assert_eq!(
        git(&["ls-remote", "--symref", &to(&dst.id)]),
        git(&["ls-remote", "--symref", &to(&src.id)])
    );
    git(&["clone", &to(&dst.id), "clone"]);
    git(&[
        "-C",
        "clone",
        "fetch",
        "origin",
        "--tags",
        "refs/notes/*:refs/notes/*",
    ]);
    git(&["-C", "clone", "fsck", "--full"]);
    assert_eq!(git(&["-C", "clone", "show", "HEAD^:old"]), pointer);
    assert_eq!(git(&["-C", "clone", "notes", "show"]), "metadata\n");
    process.0.kill().unwrap();
    drop(process);
    fs::remove_file(root.join("import.sock")).unwrap();
    let _restarted = worker(root, host, &origin);
    let verify = call!(
        c,
        &actor,
        authorize_repository_import,
        RepositoryImportRequest {
            verify_only: true,
            refs_digest: String::new(),
            ..spec
        }
    );
    request["grant"] = json!(verify.token);
    request["action"] = json!("verify");
    assert_eq!(execute(root, &request)["data"]["state"], "match");
    git(&[
        "-C",
        "clone",
        "commit",
        "--allow-empty",
        "-m",
        "after import",
    ]);
    git(&["-C", "clone", "push", "origin", "trunk"]);
    assert_eq!(execute(root, &request)["data"]["state"], "conflict");
    assert_eq!(
        execute(root, &json!({"id":ID,"action":"cleanup"}))["ok"],
        true
    );
    assert!(!job.exists());
}
