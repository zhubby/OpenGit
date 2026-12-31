// [INPUT]: 临时仓库、保存的查询、超过扫描上限的文件与已完成的索引任务
// [OUTPUT]: CLI 保存与重放、分页、路径过滤和覆盖缺口提示的真实回归
// [POS]: 复用 client.rs 的隔离 og 进程及测试服务
// [PROTOCOL]: Update this header on change, then check AGENTS.md

#[tokio::test]
async fn saved_search_round_trip() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (server, mut client) = start(&root.join("data")).await;
    let token = activate(&mut client).await;
    let og = Og {
        dir: root,
        host: &server.1,
        token: &token,
    };
    let repo = og.run(&["repo", "create", "demo"]);
    let initial = call!(
        client,
        &token,
        commit_file,
        FileChange {
            repo: "alice/demo".into(),
            branch: "main".into(),
            path: "src/search.rs".into(),
            message: "search fixture".into(),
            content: "检索第一行\n检索第二行\n".as_bytes().to_vec(),
            ..Default::default()
        }
    );
    let first = og.run(&["search", "run", "检索", "--repos", "alice/demo", "-L", "1"]);
    assert_eq!(first["hits"][0]["line"], 1);
    assert_eq!(first["truncated"], true);
    assert_eq!(first["incomplete"], false);
    assert_eq!(first["next"], 1);
    let (rows, warning) = og.output(&["search", "run", "检索", "-L", "1"], true);
    assert!(rows.contains("检索第一行") && !rows.contains("检索第二行"));
    assert!(warning.contains("--after 1"));
    let save = [
        "search",
        "save",
        "code",
        "检索",
        "--repos",
        "alice/demo",
        "--revision",
        "main",
        "--path",
        "src",
    ];
    let saved = og.run(&save);
    assert_eq!(saved["version"], 1);
    assert_eq!(saved["search"]["repos"][0], repo["id"]);
    assert_eq!(saved["search"]["revision"], "main");
    assert_eq!(saved["search"]["path"], "src");
    og.reject(&save);
    assert_eq!(og.run(&["search", "view", "code"]), saved);
    let (definition, _) = og.output(&["search", "view", "code"], true);
    assert!(definition.contains("code v1") && definition.contains("检索"));
    let rerun = og.run(&["search", "rerun", "code", "-L", "1"]);
    assert_eq!(rerun["hits"], first["hits"]);
    assert_eq!(rerun["truncated"], first["truncated"]);
    assert_eq!(rerun["incomplete"], first["incomplete"]);
    assert_eq!(rerun["next"], first["next"]);
    assert_ne!(rerun["next_cursor"], first["next_cursor"]);
    let second = og.run(&[
        "search",
        "rerun",
        "code",
        "--after",
        &first["next"].to_string(),
    ]);
    assert_eq!(second["hits"][0]["line"], 2);
    assert_eq!(second["truncated"], false);
    let another = og.run(&["search", "save", "docs", "OpenGit"]);
    assert_eq!(
        og.run(&["search", "list", "-L", "1"]),
        serde_json::json!([saved])
    );
    assert_eq!(
        og.run(&["search", "list", "--after", "code"]),
        serde_json::json!([another])
    );
    let edit = ["search", "save", "code", "第二行", "--version", "1"];
    let updated = og.run(&edit);
    assert_eq!(updated["version"], 2);
    og.reject(&edit);
    assert_eq!(og.run(&["search", "view", "code"]), updated);
    let result = og.run(&["search", "rerun", "code"]);
    assert_eq!(result["hits"], second["hits"]);
    og.reject(&["search", "delete", "code"]);
    og.run(&["search", "delete", "code", "--yes"]);
    og.reject(&["search", "view", "code"]);
    og.reject(&["search", "rerun", "code"]);
    call!(
        client,
        &token,
        commit_file,
        FileChange {
            repo: "alice/demo".into(),
            branch: "main".into(),
            path: "large.txt".into(),
            message: "large file".into(),
            content: vec![b'a'; 2 * 1024 * 1024 + 1],
            expected: initial.oid,
            ..Default::default()
        }
    );
    let rebuild = og.run(&[
        "search",
        "index",
        "rebuild",
        "--repo",
        "alice/demo",
        "--wait",
    ]);
    assert_eq!(rebuild["states"], serde_json::json!(["succeeded"]));
    let narrow = og.run(&["search", "run", "检索", "--path", "src", "-L", "1"]);
    assert_eq!(narrow["incomplete"], false);
    assert_eq!(narrow["truncated"], true);
    let partial = og.run(&["search", "rerun", "docs"]);
    assert_eq!(partial["incomplete"], true);
    assert_eq!(partial["truncated"], false);
    let (_, warning) = og.output(&["search", "rerun", "docs"], true);
    assert!(warning.contains("不完整") && !warning.contains("--after"));
}
