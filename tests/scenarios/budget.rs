// [INPUT]: Linux procfs 与真实 Git、gRPC 测试环境
// [OUTPUT]: 资源基准及大仓库传输验证
// [POS]: 重型测试在独立离线容器显式运行
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Linux 2 核和 2 GiB 隔离环境，完整运行十分钟"]
async fn resource_budget() {
    use std::time::{Duration, Instant};
    let temp = tempfile::tempdir().unwrap();
    let start_time = Instant::now();
    let (idle, _client) = start(&temp.path().join("idle")).await;
    let latency = start_time.elapsed();
    assert!(latency < Duration::from_secs(10));
    eprintln!("startup {latency:?}");
    let measure = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(300)).await;
        let status = fs::read_to_string(format!("/proc/{}/status", idle.0.id())).unwrap();
        let rss = status
            .lines()
            .find_map(|line| line.strip_prefix("VmRSS:"))
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse::<u64>()
            .unwrap();
        eprintln!("idle RSS {rss} KiB");
        assert!(rss <= 128 * 1024);
        drop(idle);
    });
    let (server, mut c) = start(&temp.path().join("load")).await;
    let a = activate(&mut c).await;
    for i in 1..20 {
        let v = call!(
            c,
            &a,
            invite,
            Login {
                login: format!("user{i}")
            }
        );
        c.accept_invite(Signup {
            login: v.id,
            secret: v.token,
        })
        .await
        .unwrap();
    }
    let mut repos = vec![];
    for n in 0..100 {
        let r = call!(
            c,
            &a,
            create_repository,
            NewRepo {
                name: format!("project{n}"),
                ..Default::default()
            }
        );
        repos.push(r.id);
    }
    let mut tasks = tokio::task::JoinSet::new();
    let repos = std::sync::Arc::new(repos);
    for worker in 0..10 {
        let mut client = Client::connect(format!("http://{}", server.1))
            .await
            .unwrap();
        let token = a.clone();
        let repos = repos.clone();
        tasks.spawn(async move {
            for n in 0..1000 {
                let item = call!(
                    client,
                    &token,
                    create_issue,
                    NewItem {
                        repo: repos[(n + worker) % 100].clone(),
                        title: format!("test #{worker} {n}"),
                        ..Default::default()
                    }
                );
                assert!(item.number > 0);
            }
        });
    }
    while let Some(result) = tasks.join_next().await {
        result.unwrap();
    }
    eprintln!("seeded 20 users, 100 repositories, 10000 issues");
    let until = Instant::now() + Duration::from_secs(600);
    let mut tasks = tokio::task::JoinSet::new();
    for worker in 0..10 {
        let mut client = Client::connect(format!("http://{}", server.1))
            .await
            .unwrap();
        let token = a.clone();
        let repos = repos.clone();
        tasks.spawn(async move {
            let mut samples = vec![];
            let mut n = worker;
            while Instant::now() < until {
                let begin = Instant::now();
                let repo = repos[n % 100].clone();
                if n % 10 == 0 {
                    call!(
                        client,
                        &token,
                        set_preference,
                        Preference {
                            repo,
                            star: n % 200 == 0,
                            ..Default::default()
                        }
                    );
                } else {
                    let i = call!(
                        client,
                        &token,
                        get_item,
                        ItemKey {
                            repo,
                            number: 1 + (n % 100) as i64
                        }
                    );
                    assert_eq!(i.state, "open");
                }
                samples.push(begin.elapsed().as_micros() as u64);
                n += 1;
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
            samples
        });
    }
    let mut values = vec![];
    while let Some(result) = tasks.join_next().await {
        values.extend(result.unwrap());
    }
    values.sort_unstable();
    let p95 = values[values.len() * 95 / 100];
    eprintln!("calls {} p95 {p95} us", values.len());
    assert!(p95 < 200000);
    measure.await.unwrap();
}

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
    drop(slow);
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    done.send(()).unwrap();
    let rss = peak.await.unwrap();
    eprintln!("1GiB push/clone peak tree RSS {rss} KiB");
    assert!(rss > 0 && rss < 1024 * 1024);
}
