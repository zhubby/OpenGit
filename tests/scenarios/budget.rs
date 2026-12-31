// [INPUT]: Linux procfs 或 macOS ps 与真实 Git、gRPC 测试环境
// [OUTPUT]: 元数据基准、大仓库传输峰值内存与慢读中断后的会话回收时间
// [POS]: 重型测试在独立临时目录显式运行，Linux 资源门槛在隔离容器验证
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Linux 2 核和 2 GiB 隔离环境，空闲五分钟后持续读写十分钟"]
async fn resource_budget() {
    load::run(true).await;
}

#[cfg(target_os = "macos")]
fn rss_tree(pid: u32) -> u64 {
    // 服务端空 PATH，嵌入式 Git 只在当前进程中执行。
    let out = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .output()
        .unwrap();
    assert!(out.status.success());
    String::from_utf8(out.stdout)
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}

#[cfg(target_os = "linux")]
fn rss_tree(pid: u32) -> u64 {
    let rss = fs::read_to_string(format!("/proc/{pid}/status")).unwrap_or_default();
    let own = rss
        .lines()
        .find_map(|line| line.strip_prefix("VmRSS:"))
        .and_then(|s| s.split_whitespace().next()?.parse::<u64>().ok())
        .unwrap_or_default();
    let mut descendants = std::collections::HashSet::new();
    if let Ok(entries) = fs::read_dir(format!("/proc/{pid}/task")) {
        for t in entries.flatten() {
            if let Ok(children) = fs::read_to_string(t.path().join("children")) {
                for id in children
                    .split_whitespace()
                    .filter_map(|s| s.parse::<u32>().ok())
                {
                    descendants.insert(id);
                }
            }
        }
    }
    own + descendants.into_iter().map(rss_tree).sum::<u64>()
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "写入 1 GiB 随机数据，需至少 6 GiB 临时空间"]
async fn big_git() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(&root.join("data")).await;
    let a = activate(&mut c).await;
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "big".into(),
            ..Default::default()
        }
    );
    let url = format!("opengit://{}/alice/big", server.1);
    let g = |args: &[&str]| git(root, &server.1, &a, args, true);
    g(&["init", "-b", "main", "data-src"]);
    let mut source = fs::File::open("/dev/urandom").unwrap();
    let mut buf = vec![0u8; 8 * 1024 * 1024];
    for i in 0..128 {
        std::io::Read::read_exact(&mut source, &mut buf).unwrap();
        fs::write(root.join(format!("data-src/chunk{i}")), &buf).unwrap();
    }
    g(&["-C", "data-src", "add", "."]);
    g(&["-C", "data-src", "commit", "-m", "1GiB"]);
    let pid = server.0.id();
    let (done, mut finished) = tokio::sync::oneshot::channel::<()>();
    let peak = tokio::spawn(async move {
        let mut peak = 0;
        loop {
            tokio::select! {
            _=&mut finished=>return peak,
            _=tokio::time::sleep(std::time::Duration::from_millis(100))=>peak=peak.max(rss_tree(pid))
            }
        }
    });
    g(&[
        "-C",
        "data-src",
        "-c",
        "pack.threads=1",
        "-c",
        "pack.windowMemory=32m",
        "-c",
        "core.compression=0",
        "push",
        &url,
        "main",
    ]);
    let slow = call!(
        c,
        &a,
        archive,
        CodeQuery {
            repo: r.id,
            ..Default::default()
        }
    );
    g(&["clone", "--no-checkout", &url, "clone"]);
    assert_eq!(
        g(&["-C", "data-src", "rev-parse", "HEAD"]),
        g(&["-C", "clone", "rev-parse", "HEAD"])
    );
    assert!(call!(c, &a, get_monitoring, Empty {}).active_streams > 0);
    let cancelled = std::time::Instant::now();
    drop(slow);
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        while call!(c, &a, get_monitoring, Empty {}).active_streams != 0 {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("cancelled archive must release its stream slot within 30 seconds");
    eprintln!("archive released in {:?}", cancelled.elapsed());
    done.send(()).unwrap();
    let rss = peak.await.unwrap();
    eprintln!("1GiB push/clone peak tree RSS {rss} KiB");
    assert!(rss > 0 && rss < 1024 * 1024);
}
