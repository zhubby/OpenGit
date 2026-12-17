// [INPUT]: 隔离 OpenGit 实例、真实 Git、og 进程与临时仓库清单
// [OUTPUT]: 双向预演、状态隔离、批量导出、部分失败与模板隔离断言
// [POS]: 不连接外部网络，使用独立客户端配置和本地裸仓库
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::{Value, json};

#[tokio::test]
async fn mirror_preview_and_batch_export() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (server, mut client) = start(&root.join("data")).await;
    let token = activate(&mut client).await;
    let git = |args: &[&str]| git(root, &server.1, &token, args, true);
    let og = |args: &[&str], ok: bool| -> Value {
        let result = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(root)
            .env_clear()
            .env("PATH", env::var_os("PATH").unwrap())
            .env("HOME", root)
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_TOKEN", &token)
            .env("OPENGIT_PLAINTEXT", "1")
            .env("OPENGIT_CONFIG_DIR", root.join("config"))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_TEMPLATE_DIR", root.join("template"))
            .args(["--json", "-R", "alice/demo", "repo"])
            .args(args)
            .output()
            .unwrap();
        let stdout = String::from_utf8(result.stdout).unwrap();
        let stderr = String::from_utf8(result.stderr).unwrap();
        for value in [&token[..], "private-endpoint"] {
            assert!(!stdout.contains(value) && !stderr.contains(value));
        }
        assert_eq!(result.status.success(), ok, "{args:?} {stderr} {stdout}");
        if stdout.is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&stdout).unwrap()
        }
    };

    // 恶意或过期的本机模板不能污染中转仓库及导出结果。
    fs::create_dir_all(root.join("template/refs/heads")).unwrap();
    fs::write(
        root.join("template/refs/heads/local"),
        "1111111111111111111111111111111111111111\n",
    )
    .unwrap();
    let repo = og(&["create", "demo", "--add-readme"], true);
    let blank = og(&["create", "empty", "--default-branch", "trunk"], true);
    let url = format!("opengit://{}/alice/demo", server.1);
    git(&["init", "--bare", "-b", "main", "private-endpoint.git"]);
    let target = root.join("private-endpoint.git");
    let remote = target.to_str().unwrap();
    let plan = og(&["mirror", "push", remote, "--dry-run"], true);
    assert_eq!(
        plan["refs"],
        json!([{"ref":"refs/heads/main","action":"create"}])
    );
    assert!(git(&["ls-remote", remote]).is_empty());
    og(&["mirror", "push", remote, "--state", "state.json"], true);
    let state = fs::read(root.join("state.json")).unwrap();
    git(&["-C", remote, "tag", "outdated"]);
    let before = git(&["ls-remote", remote]);
    let plan = og(
        &[
            "mirror",
            "push",
            remote,
            "--dry-run",
            "--prune",
            "--state",
            "state.json",
        ],
        true,
    );
    assert!(
        plan["refs"]
            .as_array()
            .unwrap()
            .contains(&json!({"ref":"refs/tags/outdated","action":"delete"}))
    );
    assert_eq!(git(&["ls-remote", remote]), before);
    assert_eq!(fs::read(root.join("state.json")).unwrap(), state);
    og(
        &["mirror", "push", remote, "--prune", "--state", "state.json"],
        false,
    );
    assert_eq!(git(&["ls-remote", remote]), before);
    let plan = og(
        &[
            "mirror",
            "pull",
            remote,
            "--dry-run",
            "--state",
            "unused.json",
        ],
        true,
    );
    assert!(
        plan["refs"]
            .as_array()
            .unwrap()
            .contains(&json!({"ref":"refs/tags/outdated","action":"create"}))
    );
    assert!(!root.join("unused.json").exists() && !root.join("unused.json.lock").exists());
    assert!(git(&["ls-remote", &url, "refs/tags/outdated"]).is_empty());
    og(&["mirror", "pull", remote, "--state", "pull.json"], true);
    assert_eq!(git(&["ls-remote", &url]), before);

    let manifest = root.join("repos.json");
    fs::write(
        &manifest,
        json!(["alice/demo", repo["id"], "../escape", "alice/empty"]).to_string(),
    )
    .unwrap();
    let args = ["export-batch", "repos.json", "snapshot", "--metadata"];
    let report = og(&args, false);
    assert_eq!(report[0]["id"], repo["id"]);
    assert!(report[1]["error"].is_string() && report[2]["error"].is_string());
    assert_eq!(report[3]["id"], blank["id"]);
    assert!(!root.join("escape").exists());
    let destination = root.join("snapshot");
    assert_eq!(fs::read_dir(&destination).unwrap().count(), 3);
    let results = fs::read(destination.join("results.json")).unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&results).unwrap(), report);
    let repo_dir = destination.join(repo["id"].as_str().unwrap());
    let blank_dir = destination.join(blank["id"].as_str().unwrap());
    assert!(repo_dir.join("metadata.jsonl").is_file());
    assert_eq!(
        git(&["ls-remote", repo_dir.join("repo.git").to_str().unwrap()]),
        before
    );
    assert_eq!(
        fs::read_to_string(blank_dir.join("repo.git/HEAD"))
            .unwrap()
            .trim(),
        "ref: refs/heads/trunk"
    );
    og(&args, false);
    assert_eq!(results, fs::read(destination.join("results.json")).unwrap());
    fs::write(&manifest, json!(["alice/demo"]).to_string()).unwrap();
    let single = og(&["export-batch", "repos.json", "git-only"], true);
    assert!(
        !root
            .join(single[0]["path"].as_str().unwrap())
            .join("metadata.jsonl")
            .exists()
    );
}
