// [INPUT]: 回环实例、临时 Ed25519 密钥与系统 Git
// [OUTPUT]: 三种协议交叉读写、分支保护和撤权回归
// [POS]: 真实进程互通，不依赖用户凭证或本机 SSH 配置
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};

pub(super) fn native_git(root: &Path, token: &str, args: &[&str], success: bool) -> String {
    let mut git = Command::new("git");
    git.current_dir(root).env("GIT_CONFIG_NOSYSTEM","1")
        .env("GIT_CONFIG_GLOBAL","/dev/null").env("GIT_TERMINAL_PROMPT","0")
        .env("GIT_SSH_COMMAND","ssh -F /dev/null -i ./client -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=./known_hosts -o ConnectTimeout=5")
        .args(["-c","user.name=Test","-c","user.email=t@invalid.test"]);
    if !token.is_empty() {
        git.env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "http.extraHeader")
            .env(
                "GIT_CONFIG_VALUE_0",
                format!(
                    "Authorization: Basic {}",
                    STANDARD.encode(format!("alice:{token}"))
                ),
            );
    }
    let out = git.args(args).output().unwrap();
    assert_eq!(
        out.status.success(),
        success,
        "{args:?} {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

#[tokio::test]
async fn native_git_interoperability() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let data = root.join("instance");
    let (server, mut c, endpoints) = launch(&data, true).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            readme: true,
            ..Default::default()
        }
    );
    let http = format!("http://{}/alice/demo.git", endpoints[0]);
    let ssh = format!("ssh://git@{}/alice/demo.git", endpoints[1]);
    let helper = format!("opengit://{}/alice/demo", server.1);
    assert!(
        Command::new("ssh-keygen")
            .current_dir(root)
            .args(["-q", "-t", "ed25519", "-N", "", "-f", "client"])
            .status()
            .unwrap()
            .success()
    );
    let public_key = fs::read_to_string(root.join("client.pub")).unwrap();
    let key = NewSshKey {
        title: "dev".into(),
        public_key,
    };
    native_git(root, "", &["ls-remote", &ssh], false);
    let added = call!(c, &a, add_ssh_key, key.clone());
    assert_eq!(
        call!(c, &a, list_ssh_keys, Empty {}).keys,
        vec![added.clone()]
    );
    assert_eq!(
        c.add_ssh_key(req(&b, key)).await.unwrap_err().code(),
        Code::AlreadyExists
    );
    let id = Key { id: added.id };
    assert!(c.delete_ssh_key(req(&b, id.clone())).await.is_err());
    native_git(root, "", &["ls-remote", &http], false);
    native_git(root, &b, &["ls-remote", &http], false);
    native_git(root, &a, &["clone", &http, "source"], true);
    let src = root.join("source");
    for file in ["client", "known_hosts"] {
        fs::copy(root.join(file), src.join(file)).unwrap();
    }
    native_git(&src, "", &["commit", "--allow-empty", "-m", "ssh"], true);
    let reader = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: repo.id.clone(),
            role: 1,
            ..Default::default()
        }
    );
    native_git(root, &reader.token, &["ls-remote", &http], true);
    native_git(&src, &reader.token, &["push", "origin", "main"], false);
    native_git(&src, "", &["push", &ssh, "main"], true);
    let first = native_git(&src, "", &["rev-parse", "HEAD"], true);
    assert!(git(root, &server.1, &a, &["ls-remote", &helper, "main"], true).starts_with(&first));
    native_git(root, "", &["clone", &ssh, "clone"], true);
    native_git(&src, "", &["commit", "--allow-empty", "-m", "http"], true);
    native_git(&src, &a, &["push", "origin", "main"], true);
    let head = native_git(&src, "", &["rev-parse", "HEAD"], true);
    assert!(native_git(root, "", &["ls-remote", &ssh, "main"], true).starts_with(&head));
    let clone = root.join("clone");
    for file in ["client", "known_hosts"] {
        fs::copy(root.join(file), clone.join(file)).unwrap();
    }
    native_git(&clone, "", &["pull", "--ff-only"], true);
    assert_eq!(native_git(&clone, "", &["rev-parse", "HEAD"], true), head);
    call!(
        c,
        &a,
        set_rules,
        Rules {
            repo: repo.id.clone(),
            require_mr: true,
            ..Default::default()
        }
    );
    native_git(
        &src,
        "",
        &["commit", "--allow-empty", "-m", "blocked"],
        true,
    );
    native_git(&src, &a, &["push", "origin", "main"], false);
    native_git(&src, "", &["push", &ssh, "main"], false);
    assert!(native_git(root, &a, &["ls-remote", &http, "main"], true).starts_with(&head));
    call!(c, &a, delete_ssh_key, id);
    native_git(root, "", &["ls-remote", &ssh], false);
    let events = call!(
        c,
        &a,
        list_events,
        EventQuery {
            repo: repo.id,
            ..Default::default()
        }
    );
    assert_eq!(
        events.events.iter().filter(|e| e.action == "push").count(),
        2
    );
}

#[tokio::test]
async fn ssh_credentials_are_reset_on_restore() {
    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path().join("data");
    let (server, mut c, _) = launch(&data, true).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let make_key = |name: &str| {
        assert!(
            Command::new("ssh-keygen")
                .current_dir(tmp.path())
                .args(["-q", "-t", "ed25519", "-N", "", "-f", name])
                .status()
                .unwrap()
                .success()
        );
        NewSshKey {
            title: name.into(),
            public_key: fs::read_to_string(tmp.path().join(format!("{name}.pub"))).unwrap(),
        }
    };
    call!(c, &a, add_ssh_key, make_key("alice"));
    let bob = call!(c, &b, add_ssh_key, make_key("bob"));
    call!(
        c,
        &a,
        set_disabled,
        User {
            login: "bob".into(),
            disabled: true,
            ..Default::default()
        }
    );
    let admin_key = call!(
        c,
        &a,
        add_ssh_key,
        NewSshKey {
            title: "reassigned".into(),
            public_key: bob.public_key
        }
    );
    assert_ne!(admin_key.id, bob.id);
    drop(server);
    let backup = tmp.path().join("backup");
    let restored = tmp.path().join("restored");
    for (action, path) in [("backup", &data), ("restore", &restored)] {
        assert!(
            Command::new(SERVER)
                .arg(action)
                .arg(&backup)
                .env("OPENGIT_DATA", path)
                .env("OPENGIT_RECOVERY_TOKEN", SECRET)
                .status()
                .unwrap()
                .success()
        );
    }
    let (_server, mut c) = start(&restored).await;
    assert!(call!(c, SECRET, list_ssh_keys, Empty {}).keys.is_empty());
    assert!(!restored.join("ssh_host_ed25519_key").exists());
}

#[test]
fn reject_insecure_http_listener() {
    let tmp = tempfile::tempdir().unwrap();
    let out = Command::new(SERVER)
        .env("OPENGIT_BOOTSTRAP", SECRET)
        .env("OPENGIT_DATA", tmp.path())
        .env("OPENGIT_LISTEN", "127.0.0.1:0")
        .env("OPENGIT_GIT_HTTP_LISTEN", "0.0.0.0:0")
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("证书"));
}
