// [INPUT]: 关闭定时维护的隔离实例、管理员令牌和临时仓库
// [OUTPUT]: 在线启停巡检与回收、无关变更保持原计划、删除引用的保留期与历史到期时间回归
// [POS]: 通过真实 gRPC 服务保存配置、检查监控报告和回读已删除的分支
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::time::{Duration, UNIX_EPOCH};
use tokio::time::{sleep, timeout};

#[tokio::test]
async fn maintenance_settings_reschedule_without_restart() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let token = activate(&mut c).await;
    super::upkeep::create(&mut c, &token, "schedules").await;
    let mut settings = call!(c, &token, get_system_settings, Empty {});
    assert_eq!(
        (
            settings.verify_interval_seconds,
            settings.gc_interval_seconds
        ),
        (Some(0), Some(0))
    );
    for seconds in [60, 1] {
        settings.verify_interval_seconds = Some(seconds);
        settings.gc_interval_seconds = Some(seconds);
        settings = call!(c, &token, update_system_settings, settings);
        let stats = call!(c, &token, get_monitoring, Empty {});
        assert_eq!(stats.verify_interval_seconds, u64::from(seconds));
        assert_eq!(stats.gc_interval_seconds, u64::from(seconds));
    }
    timeout(Duration::from_secs(12), async {
        loop {
            let stats = call!(c, &token, get_monitoring, Empty {});
            if let (Some(verify), Some(gc)) = (stats.last_verify, stats.last_gc) {
                assert!(verify.scheduled && gc.scheduled && !verify.gc && gc.gc);
                assert_eq!((verify.completed, gc.completed), (1, 1));
                break;
            }
            // 持续保存其他配置，不能让两个定时任务一直等待下一个完整间隔。
            settings.web_readers = if settings.web_readers == 256 {
                257
            } else {
                256
            };
            settings = call!(c, &token, update_system_settings, settings);
            sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .unwrap();
    settings.verify_interval_seconds = Some(0);
    settings.gc_interval_seconds = Some(0);
    call!(c, &token, update_system_settings, settings);
    let stopped = timeout(Duration::from_secs(12), async {
        loop {
            let stats = call!(c, &token, get_monitoring, Empty {});
            if !stats.running {
                break stats;
            }
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        (stopped.verify_interval_seconds, stopped.gc_interval_seconds),
        (0, 0)
    );
    sleep(Duration::from_millis(1500)).await;
    let later = call!(c, &token, get_monitoring, Empty {});
    assert!(!later.running);
    assert_eq!(later.last_verify, stopped.last_verify);
    assert_eq!(later.last_gc, stopped.last_gc);
}

#[tokio::test]
async fn maintenance_settings_retention_applies_only_to_new_deletions() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let token = activate(&mut c).await;
    let repo = super::upkeep::create(&mut c, &token, "retention").await;
    let dir = tmp.path().join("repos").join(&repo);
    let head = git(&dir, "", "", &["rev-parse", "HEAD"], true);
    let mut settings = call!(c, &token, get_system_settings, Empty {});
    let mut first = None;
    let now = || UNIX_EPOCH.elapsed().unwrap().as_secs() as i64;
    for days in [7, 1] {
        settings.ref_retention_days = Some(days);
        settings = call!(c, &token, update_system_settings, settings);
        let name = format!("refs/heads/removed-{days}");
        let change = |target, expected| RefChange {
            repo: repo.clone(),
            name: name.clone(),
            target,
            expected,
        };
        call!(c, &token, change_ref, change(head.clone(), String::new()));
        let before = now();
        call!(c, &token, change_ref, change(String::new(), head.clone()));
        let after = now();
        let deleted = call!(c, &token, list_deleted_refs, Repo { repo: repo.clone() }).refs;
        let entry = deleted.iter().find(|entry| entry.name == name).unwrap();
        assert!((before..=after).contains(&(entry.expires - i64::from(days) * 86400)));
        if let Some(original) = &first {
            assert!(deleted.contains(original));
        } else {
            first = Some(entry.clone());
        }
    }
}
