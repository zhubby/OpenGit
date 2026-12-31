// [INPUT]: 回环地址上的真实服务、临时 SQLite 实例、各自独立的账号邮箱和 gRPC 连接
// [OUTPUT]: 读写耗时分位数、失败率、RSS、文件描述符、磁盘和队列采样、重启后逐笔核对和未确认写入追查
// [POS]: 按需运行元数据负载，Linux 的 budget::resource_budget 复用完整规模
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::{
    collections::HashSet,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::time::{sleep, timeout};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "元数据负载，默认短测，OPENGIT_LOAD=full 开启完整规模"]
async fn metadata_load() {
    let full = match env::var("OPENGIT_LOAD").as_deref() {
        Ok("full") => true,
        Err(env::VarError::NotPresent) => false,
        _ => panic!("OPENGIT_LOAD 只能为 full 或未设置"),
    };
    run(full).await;
}

async fn isolated(root: &Path) -> (Server, Client) {
    // 独立进程不继承数据库地址、凭据、外部监听或回调配置。
    let mut command = Command::new(SERVER);
    command
        .env_clear()
        .env("OPENGIT_DATABASE", "sqlite")
        .env("OPENGIT_RATE_PER_MINUTE", "0")
        .env("OPENGIT_VERIFY_INTERVAL_SECONDS", "0")
        .env("OPENGIT_GC_INTERVAL_SECONDS", "0");
    let (server, mut client, _) = spawn_server(root, command).await;
    let health = client.health(Empty {}).await.unwrap().into_inner();
    assert!(health.ready && health.database == "sqlite");
    (server, client)
}

#[cfg(target_os = "linux")]
fn rss_kib(server: &Server) -> u64 {
    let status = fs::read_to_string(format!("/proc/{}/status", server.0.id())).unwrap();
    status
        .lines()
        .find_map(|line| line.strip_prefix("VmRSS:"))
        .and_then(|v| v.split_whitespace().next()?.parse().ok())
        .unwrap()
}

async fn seed(
    c: &mut Client,
    workers: usize,
    repos: usize,
    per_repo: usize,
) -> (Vec<(String, String)>, Vec<Item>) {
    let admin = activate(c).await;
    let mut users = vec![("alice".to_owned(), admin.clone())];
    for n in 1..2 * workers {
        let login = format!("user{n}");
        let invite = call!(
            c,
            &admin,
            invite,
            Login {
                login: login.clone()
            }
        );
        let credential = c
            .accept_invite(Signup {
                login: invite.id,
                email: format!("{login}@example.com"),
                secret: invite.token,
            })
            .await
            .unwrap()
            .into_inner();
        users.push((login, credential.token));
    }
    let mut items = Vec::with_capacity(repos * per_repo);
    for n in 0..repos {
        let repo = call!(
            c,
            &admin,
            create_repository,
            NewRepo {
                name: format!("project{n}"),
                public: true,
                ..Default::default()
            }
        );
        for index in 1..=per_repo {
            let title = format!("seed-{n}-{index}");
            let item = call!(
                c,
                &admin,
                create_issue,
                NewItem {
                    repo: repo.id.clone(),
                    title: title.clone(),
                    ..Default::default()
                }
            );
            assert_eq!(item.number, index as i64);
            assert_eq!(item.repo, repo.id);
            assert_eq!(item.title, title);
            items.push(item);
        }
    }
    eprintln!(
        "users={} repositories={repos} seeded={} clients={workers}",
        users.len(),
        items.len()
    );
    (users, items)
}

#[derive(Default)]
struct Stats {
    reads: Vec<Duration>,
    writes: Vec<Duration>,
    errors: usize,
    confirmed: Vec<Item>,
    unconfirmed: Vec<(String, String, String)>,
}

async fn worker(
    mut client: Client,
    id: usize,
    users: Vec<(String, String)>,
    items: Arc<Vec<Item>>,
    until: Instant,
) -> Stats {
    let mut stats = Stats::default();
    let mut round = 0;
    // 互质步长轮询 20 或 10000 个种子工单，打散相邻客户端访问的仓库。
    let mut cursor = id * 997;
    while Instant::now() < until {
        // 每个客户端完成整轮，写入的时点按客户端错开。
        let (login, token) = &users[round % users.len()];
        for slot in 0..10 {
            let target = &items[cursor % items.len()];
            cursor += 7919;
            let write = slot == id;
            let title = format!("load-{id}-{round}");
            let start = Instant::now();
            let result = timeout(Duration::from_secs(5), async {
                if write {
                    client
                        .create_issue(req(
                            token,
                            NewItem {
                                repo: target.repo.clone(),
                                title: title.clone(),
                                ..Default::default()
                            },
                        ))
                        .await
                } else {
                    client
                        .get_item(req(
                            token,
                            ItemKey {
                                repo: target.repo.clone(),
                                number: target.number,
                            },
                        ))
                        .await
                }
            })
            .await;
            let elapsed = start.elapsed();
            if write {
                stats.writes.push(elapsed);
            } else {
                stats.reads.push(elapsed);
            }
            if write && !matches!(result, Ok(Ok(_))) {
                stats
                    .unconfirmed
                    .push((target.repo.clone(), login.clone(), title.clone()));
            }
            let error = match result {
                Ok(Ok(response)) => {
                    let item = response.into_inner();
                    if write {
                        let valid = item.repo == target.repo
                            && item.number > items.last().unwrap().number
                            && item.title == title
                            && item.author == *login
                            && item.kind == "issue"
                            && item.state == "open";
                        stats.confirmed.push(item);
                        (!valid).then_some(Code::DataLoss)
                    } else {
                        (item != *target).then_some(Code::DataLoss)
                    }
                }
                Ok(Err(status)) => Some(status.code()),
                Err(_) => Some(Code::DeadlineExceeded),
            };
            if let Some(code) = error {
                if stats.errors == 0 {
                    eprintln!("client={id} round={round} write={write} first_error={code:?}");
                }
                stats.errors += 1;
            }
            sleep(Duration::from_millis(30)).await;
        }
        round += 1;
    }
    stats
}

fn distribution(name: &str, values: &mut [Duration]) -> Duration {
    values.sort_unstable();
    let rank = |p: usize| values[(values.len() * p).div_ceil(100) - 1];
    let slow = values
        .iter()
        .filter(|v| **v > Duration::from_millis(200))
        .count();
    eprintln!(
        "{name} samples={} p50_us={} p95_us={} p99_us={} max_us={} over_200ms={slow}",
        values.len(),
        rank(50).as_micros(),
        rank(95).as_micros(),
        rank(99).as_micros(),
        values.last().unwrap().as_micros()
    );
    rank(95)
}

fn resources(pid: u32, root: &Path, elapsed: Duration) {
    let output = |cmd: &str, args: &[&str]| {
        let out = Command::new(cmd).args(args).output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
    };
    let process = pid.to_string();
    let rss = output("ps", &["-o", "rss=", "-p", &process]);
    let fds = fs::read_dir(format!("/proc/{pid}/fd"))
        .ok()
        .map(|v| v.count())
        .or_else(|| {
            output("lsof", &["-nP", "-Ff", "-p", &process]).map(|s| {
                s.lines()
                    .filter(|line| {
                        line.strip_prefix('f')
                            .is_some_and(|n| n.parse::<u64>().is_ok())
                    })
                    .count()
            })
        });
    let disk = output("du", &["-sk", root.to_str().unwrap()])
        .and_then(|s| s.split_whitespace().next().map(String::from));
    let db = rusqlite::Connection::open_with_flags(
        root.join("meta.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let queue: i64 = db
        .query_row(
            "SELECT count(*) FROM platform_tasks WHERE state IN ('queued','running')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    eprintln!(
        "sample seconds={} rss_kib={} fds={} disk_kib={} queue={queue}",
        elapsed.as_secs(),
        rss.as_deref().unwrap_or("NA"),
        fds.map_or_else(|| "NA".into(), |n| n.to_string()),
        disk.as_deref().unwrap_or("NA")
    );
}

async fn verify(c: &mut Client, admin: &str, items: &[Item]) -> usize {
    let mut keys = HashSet::new();
    let mut errors = 0;
    for item in items {
        let key = ItemKey {
            repo: item.repo.clone(),
            number: item.number,
        };
        let got = timeout(Duration::from_secs(5), c.get_item(req(admin, key))).await;
        if !keys.insert((&item.repo, item.number))
            || !matches!(got, Ok(Ok(ref response)) if response.get_ref() == item)
        {
            if errors == 0 {
                eprintln!("first_mismatch repo={} number={}", item.repo, item.number);
            }
            errors += 1;
        }
    }
    errors
}

// 未收到确认的请求可能已提交。按稳定编号翻页，避免检索索引延迟影响判断。
async fn find_write(
    c: &mut Client,
    admin: &str,
    repo: &str,
    login: &str,
    title: &str,
) -> Option<bool> {
    let mut after = 0;
    loop {
        let page = c
            .list_items(req(
                admin,
                Filter {
                    repo: repo.into(),
                    author: login.into(),
                    after,
                    limit: 100,
                    ..Default::default()
                },
            ))
            .await
            .ok()?
            .into_inner()
            .items;
        if page.is_empty() {
            return Some(false);
        }
        if page
            .iter()
            .any(|item| item.repo == repo && item.author == login && item.title == title)
        {
            return Some(true);
        }
        let next = page.last()?.number;
        if next <= after {
            return None;
        }
        after = next;
    }
}

async fn inspect_failures(c: &mut Client, admin: &str, writes: &[(String, String, String)]) {
    if writes.is_empty() {
        return;
    }
    let mut found = 0;
    let mut absent = 0;
    let _ = timeout(Duration::from_secs(30), async {
        for (repo, login, title) in writes {
            match find_write(c, admin, repo, login, title).await {
                Some(true) => found += 1,
                Some(false) => absent += 1,
                None => {}
            }
        }
    })
    .await;
    eprintln!(
        "unconfirmed={} found={found} absent={absent} unknown={}",
        writes.len(),
        writes.len() - found - absent
    );
}

pub(super) async fn run(full: bool) {
    let (workers, repos, per_repo, seconds) = if full {
        (10, 100, 100, 600)
    } else {
        (2, 4, 5, 2)
    };
    let tmp = tempfile::tempdir().unwrap();
    let startup = Instant::now();
    let (server, mut c) = isolated(tmp.path()).await;
    let startup = startup.elapsed();
    eprintln!(
        "full={full} os={} arch={} startup={startup:?}",
        env::consts::OS,
        env::consts::ARCH
    );
    assert!(startup <= Duration::from_secs(10));
    #[cfg(target_os = "linux")]
    if full {
        sleep(Duration::from_secs(300)).await;
        let rss = rss_kib(&server);
        eprintln!("idle_seconds=300 rss_kib={rss}");
        assert!((1..=128 * 1024).contains(&rss));
    }
    let (users, items) = seed(&mut c, workers, repos, per_repo).await;
    drop(c);
    let mut clients = Vec::new();
    for _ in 0..workers {
        clients.push(
            Client::connect(format!("http://{}", server.1))
                .await
                .unwrap(),
        );
    }
    let items = Arc::new(items);
    let mut tasks = tokio::task::JoinSet::new();
    let mut stats = Stats::default();
    let pid = server.0.id();
    resources(pid, tmp.path(), Duration::ZERO);
    let start = Instant::now();
    let until = start + Duration::from_secs(seconds);
    for (id, client) in clients.into_iter().enumerate() {
        tasks.spawn(worker(
            client,
            id,
            users[2 * id..2 * id + 2].to_vec(),
            items.clone(),
            until,
        ));
    }
    let mut interval = tokio::time::interval(Duration::from_secs(30));
    interval.tick().await;
    loop {
        let result = tokio::select! {
            result = tasks.join_next() => result,
            _ = interval.tick() => {
                let root = tmp.path().to_path_buf();
                tokio::task::spawn_blocking(move || resources(pid, &root, start.elapsed())).await.unwrap();
                continue;
            }
        };
        let Some(result) = result else { break };
        let partial = result.unwrap();
        assert!(!partial.writes.is_empty());
        stats.reads.extend(partial.reads);
        stats.writes.extend(partial.writes);
        stats.confirmed.extend(partial.confirmed);
        stats.unconfirmed.extend(partial.unconfirmed);
        stats.errors += partial.errors;
    }
    let elapsed = start.elapsed();
    resources(pid, tmp.path(), elapsed);
    drop(server);
    let reads = stats.reads.len();
    let writes = stats.writes.len();
    let read_p95 = distribution("read", &mut stats.reads);
    let write_p95 = distribution("write", &mut stats.writes);
    stats.reads.extend(stats.writes);
    let all_p95 = distribution("combined", &mut stats.reads);
    eprintln!(
        "elapsed={elapsed:?} reads={reads} writes={writes} errors={} error_rate={:.6} read_p95={read_p95:?} write_p95={write_p95:?} p95={all_p95:?}",
        stats.errors,
        stats.errors as f64 / (reads + writes) as f64
    );
    let (_restarted, mut c) = isolated(tmp.path()).await;
    let seed_errors = verify(&mut c, &users[0].1, &items).await;
    let mismatches = verify(&mut c, &users[0].1, &stats.confirmed).await;
    eprintln!(
        "seed_mismatches={seed_errors} restart_checked={} mismatches={mismatches}",
        stats.confirmed.len()
    );
    inspect_failures(&mut c, &users[0].1, &stats.unconfirmed).await;
    assert_eq!(reads, writes * 9);
    assert_eq!(stats.errors, 0);
    assert_eq!(stats.confirmed.len(), writes);
    assert_eq!(seed_errors, 0);
    assert_eq!(mismatches, 0);
    assert!(all_p95 <= Duration::from_millis(200));
}
