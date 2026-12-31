// [INPUT]: 隔离 SQLite 实例、回环 gRPC 客户端和合成的多仓代码
// [OUTPUT]: 构建和单文件更新可见延迟、单仓与跨仓检索 p50、p95、p99、数据库大小和服务 RSS
// [POS]: 按需运行搜索基准，同时核对跨批次行号、长行片段和增量结果
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::time::{Duration, Instant};

const FILES: usize = 100;
const LINES: usize = 1000;
const NEEDLE: &str = "sparse_search_marker";

fn file(repo: &str, expected: &str, index: usize) -> FileChange {
    let mut text = format!("// file {index}\n");
    text.push_str(&"let value = 42;\n".repeat(LINES - 2));
    if index == FILES - 1 {
        text.push_str(&"界".repeat(600));
        text.push_str(NEEDLE);
    } else if expected.is_empty() {
        text.push_str("// initial");
    } else {
        text.push_str("// updated_marker");
    }
    FileChange {
        repo: repo.into(),
        branch: "main".into(),
        expected: expected.into(),
        message: "search load".into(),
        path: format!("src/file-{index:03}.rs"),
        content: text.into_bytes(),
        delete: false,
    }
}

async fn index(c: &mut Client, token: &str, repo: &str, files: Vec<FileChange>) -> String {
    let revision = call!(c, token, commit_files, FileBatch { files }).oid;
    let start = Instant::now();
    let query = SearchIndexQuery {
        repo: repo.into(),
        ..Default::default()
    };
    loop {
        let result = call!(c, token, get_search_index_status, query.clone());
        let status = &result.indexes[0];
        if status.revision == revision && status.state == "ready" && status.symbols_ready {
            assert_eq!(status.documents, (FILES * LINES + 1) as i64);
            eprintln!("commit_to_ready_ms={}", start.elapsed().as_millis());
            return revision;
        }
        assert!(start.elapsed() < Duration::from_secs(180), "{status:?}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn request(repos: &[String], query: &str) -> SearchResourcesRequest {
    SearchResourcesRequest {
        repos: repos.to_vec(),
        query: query.into(),
        kinds: vec!["code".into()],
        ..Default::default()
    }
}

async fn measure(server: &Server, token: &str, repos: &[String]) {
    let mut workers = Vec::new();
    let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(4));
    for _ in 0..4 {
        let mut c = Client::connect(format!("http://{}", server.1))
            .await
            .unwrap();
        let user = token.to_owned();
        let query = request(repos, NEEDLE);
        let ready = barrier.clone();
        workers.push(tokio::spawn(async move {
            let mut samples = Vec::new();
            ready.wait().await;
            for _ in 0..10 {
                let start = Instant::now();
                let result = call!(c, &user, search_resources, query.clone());
                samples.push(start.elapsed().as_micros());
                assert!(!result.index_lag && !result.partial && !result.truncated);
                assert_eq!(result.results.len(), query.repos.len());
                let mut seen = std::collections::HashSet::new();
                for hit in result.results {
                    assert!(seen.insert(hit.repo));
                    assert_eq!(hit.number, LINES as i64);
                    assert_eq!(hit.path, format!("src/file-{:03}.rs", FILES - 1));
                    assert!(hit.snippet.contains(NEEDLE) && hit.snippet.len() <= 1024);
                }
            }
            samples
        }));
    }
    let mut samples = Vec::new();
    for worker in workers {
        samples.extend(worker.await.unwrap());
    }
    samples.sort_unstable();
    let percentile = |n: usize| samples[(samples.len() * n).div_ceil(100) - 1];
    eprintln!(
        "repos={} samples={} p50_us={} p95_us={} p99_us={} max_us={}",
        repos.len(),
        samples.len(),
        percentile(50),
        percentile(95),
        percentile(99),
        samples.last().unwrap()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "四仓共 40 万行代码，测量索引与检索开销"]
async fn indexed_search() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let mut command = Command::new(SERVER);
    command
        .env_clear()
        .env("OPENGIT_DATABASE", "sqlite")
        .env("OPENGIT_VERIFY_INTERVAL_SECONDS", "0")
        .env("OPENGIT_GC_INTERVAL_SECONDS", "0");
    let (server, mut c, _) = spawn_server(root, command).await;
    let token = activate(&mut c).await;
    let mut repos = Vec::new();
    let mut revisions = Vec::new();
    for i in 0..4 {
        let repo = call!(
            c,
            &token,
            create_repository,
            NewRepo {
                name: format!("search-{i}"),
                ..Default::default()
            }
        )
        .id;
        let files = (0..FILES).map(|n| file(&repo, "", n)).collect();
        revisions.push(index(&mut c, &token, &repo, files).await);
        repos.push(repo);
    }
    eprintln!("incremental update");
    index(
        &mut c,
        &token,
        &repos[0],
        vec![file(&repos[0], &revisions[0], 0)],
    )
    .await;
    let result = call!(
        c,
        &token,
        search_resources,
        request(&repos, "updated_marker")
    );
    assert!(!result.index_lag && !result.partial && !result.truncated);
    assert_eq!(result.results.len(), 1);
    assert_eq!(result.results[0].repo, "alice/search-0");
    measure(&server, &token, &repos[..1]).await;
    measure(&server, &token, &repos).await;
    for name in ["meta.db", "meta.db-wal"] {
        let size = fs::metadata(root.join(name)).map_or(0, |file| file.len());
        eprintln!("{name}_bytes={size}");
    }
    #[cfg(unix)]
    {
        let stats = Command::new("ps")
            .args(["-o", "rss=", "-p", &server.0.id().to_string()])
            .output()
            .unwrap();
        assert!(stats.status.success());
        eprintln!(
            "rss_kib={}",
            String::from_utf8(stats.stdout).unwrap().trim()
        );
    }
}
