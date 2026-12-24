// [INPUT]: 当前账号可见的仓库、默认分支 Git 对象、主页统计查询窗口和语言筛选。
// [OUTPUT]: 服务端聚合的贡献趋势、语言分布、开放工作项数量和可见性版本。
// [POS]: P2-2 个人主页统计 RPC，按权限聚合并缓存有界结果，不让 Web 跨仓拼接长期历史。
// [PROTOCOL]: Update this header, then check AGENTS.md

use crate::{path_rules, repos, repository_summary, store::*};
use git2::Repository as Bare;
use std::collections::HashSet;

const DEFAULT_WINDOW_DAYS: i64 = 90;
const DEFAULT_BUCKET_DAYS: i64 = 1;
const MAX_WINDOW_DAYS: i64 = 365;
const MAX_REPOSITORIES: usize = 100;
const MAX_COMMITS_PER_REPOSITORY: usize = 20_000;
const CACHE_TTL: i64 = 30;

fn query_values(x: &HomeStatsQuery) -> R<(i64, i64, String, String)> {
    let window_days = if x.window_days == 0 {
        DEFAULT_WINDOW_DAYS
    } else {
        x.window_days
    };
    let bucket_days = if x.bucket_days == 0 {
        DEFAULT_BUCKET_DAYS
    } else {
        x.bucket_days
    };
    ensure!(
        (1..=MAX_WINDOW_DAYS).contains(&window_days),
        bad("window_days")
    );
    ensure!(matches!(bucket_days, 1 | 7 | 30), bad("bucket_days"));
    let timezone = if x.timezone.is_empty() {
        "UTC".to_owned()
    } else {
        ensure!(
            matches!(x.timezone.as_str(), "UTC" | "Etc/UTC"),
            bad("timezone")
        );
        "UTC".to_owned()
    };
    ensure!(x.language.chars().count() <= 64, bad("language"));
    ensure!(!x.language.chars().any(|c| c.is_control()), bad("language"));
    Ok((
        window_days,
        bucket_days,
        timezone,
        x.language.trim().to_owned(),
    ))
}

fn visible_repositories(c: &Ctx) -> R<Vec<Repository>> {
    let mut repositories = Vec::new();
    let mut after = 0;
    loop {
        let page = repos::visible_repositories(
            c,
            Page {
                after,
                limit: 200,
                ..Default::default()
            },
        )?;
        if page.repositories.is_empty() {
            break;
        }
        after = page
            .repositories
            .last()
            .map(|repo| repo.cursor)
            .unwrap_or(after);
        repositories.extend(page.repositories);
        if repositories.len() < 200 || after == 0 {
            break;
        }
    }
    Ok(repositories)
}

fn work_counts(c: &Ctx, repo: &Repository) -> R<(i64, i64)> {
    c.db.query_row(
        c.db.dialect(
            "SELECT
                (SELECT count(*) FROM items WHERE repo=? AND json_extract(body,'$.kind')='issue' AND json_extract(body,'$.state')='open'),
                (SELECT count(*) FROM items WHERE repo=? AND json_extract(body,'$.kind')='mr' AND json_extract(body,'$.state')='open' AND coalesce(json_extract(body,'$.draft'),0)=0)",
            "SELECT
                (SELECT count(*) FROM items WHERE repo=? AND body::jsonb->>'kind'='issue' AND body::jsonb->>'state'='open'),
                (SELECT count(*) FROM items WHERE repo=? AND body::jsonb->>'kind'='mr' AND body::jsonb->>'state'='open' AND body::jsonb->>'draft' IS DISTINCT FROM 'true')",
        ),
        params![repo.id, repo.id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
}

fn visibility(c: &Ctx, repositories: &[Repository]) -> R<(String, Vec<(Repository, bool)>)> {
    let mut material = String::new();
    let mut scoped = Vec::with_capacity(repositories.len());
    for repo in repositories {
        let restricted = path_rules::has_rules(c, repo, "read")?;
        material.push_str(&format!(
            "{}:{}:{}:{}:{};",
            repo.id, repo.version, repo.role, repo.branch, restricted
        ));
        scoped.push((repo.clone(), restricted));
    }
    Ok((hash(material), scoped))
}

fn commit_trend(
    c: &Ctx,
    repositories: &[(Repository, bool)],
    start: i64,
    end: i64,
    bucket_seconds: i64,
    bucket_count: usize,
) -> R<(Vec<i64>, bool)> {
    let mut buckets = vec![0; bucket_count];
    let mut seen = HashSet::new();
    let mut truncated = false;
    for (repo, restricted) in repositories {
        if *restricted {
            truncated = true;
            continue;
        }
        let dir = crate::git::path(c, repo);
        let bare = Bare::open_bare(dir)?;
        let head = opengit_git::current(&bare, &format!("refs/heads/{}", repo.branch))?;
        if head.is_zero() {
            continue;
        }
        let mut walk = bare.revwalk()?;
        walk.push(head)?;
        walk.set_sorting(git2::Sort::TIME)?;
        let mut visited = 0;
        for oid in walk {
            if visited >= MAX_COMMITS_PER_REPOSITORY {
                truncated = true;
                break;
            }
            visited += 1;
            let oid = oid?;
            if !seen.insert(oid) {
                continue;
            }
            let commit = bare.find_commit(oid)?;
            let timestamp = commit.author().when().seconds();
            if timestamp < start {
                break;
            }
            if timestamp >= end
                || !commit
                    .author()
                    .name()
                    .unwrap_or_default()
                    .eq_ignore_ascii_case(&c.user)
            {
                continue;
            }
            let index = ((timestamp - start) / bucket_seconds) as usize;
            if index < buckets.len() {
                buckets[index] += 1;
            }
        }
    }
    Ok((buckets, truncated))
}

fn calculate(
    c: &Ctx,
    window_days: i64,
    bucket_days: i64,
    timezone: String,
    language_filter: String,
    repositories: Vec<Repository>,
    visibility_version: String,
    scoped: Vec<(Repository, bool)>,
) -> R<HomeStats> {
    let to = now();
    let from = to - window_days * 24 * 60 * 60;
    let bucket_seconds = bucket_days * 24 * 60 * 60;
    let bucket_count = ((window_days + bucket_days - 1) / bucket_days) as usize;
    let (commits, mut truncated) = commit_trend(
        c,
        &scoped[..scoped.len().min(MAX_REPOSITORIES)],
        from,
        to,
        bucket_seconds,
        bucket_count,
    )?;
    let sampled = scoped.len() > MAX_REPOSITORIES;
    truncated |= sampled;
    let mut language_counts = std::collections::BTreeMap::<String, i64>::new();
    for (repo, restricted) in scoped.iter().take(MAX_REPOSITORIES) {
        if *restricted {
            truncated = true;
            continue;
        }
        let (counts, limited) = repository_summary::language_distribution(c, repo)?;
        truncated |= limited;
        for (language, files) in counts {
            if language_filter.is_empty() || language.eq_ignore_ascii_case(&language_filter) {
                *language_counts.entry(language).or_default() += files;
            }
        }
    }
    let mut open_issues = 0;
    let mut open_merge_requests = 0;
    for repo in &repositories {
        let (issues, merge_requests) = work_counts(c, repo)?;
        open_issues += issues;
        open_merge_requests += merge_requests;
    }
    let commit_trend = commits
        .into_iter()
        .enumerate()
        .map(|(index, commits)| {
            let start = from + index as i64 * bucket_seconds;
            HomeStatsBucket {
                start,
                end: (start + bucket_seconds).min(to),
                commits,
            }
        })
        .collect::<Vec<_>>();
    let total_contributions = commit_trend.iter().map(|bucket| bucket.commits).sum();
    Ok(HomeStats {
        from,
        to,
        window_days,
        bucket_days,
        timezone,
        branch_scope: "default".into(),
        event_types: vec!["commit".into()],
        commit_trend,
        languages: language_counts
            .into_iter()
            .map(|(language, files)| HomeLanguageStat { language, files })
            .collect(),
        total_contributions,
        repositories: repositories.len() as i64,
        open_issues,
        open_merge_requests,
        sampled,
        truncated,
        visibility_version,
        language_filter,
    })
}

pub fn get_home_stats(c: &Ctx, query: HomeStatsQuery) -> R<HomeStats> {
    c.unrestricted()?;
    let (window_days, bucket_days, timezone, language_filter) = query_values(&query)?;
    let repositories = visible_repositories(c)?;
    let (visibility_version, scoped) = visibility(c, &repositories)?;
    let cache_key = hash(format!(
        "{}:{}:{}:{}:{}:{}",
        c.root.display(),
        c.user,
        visibility_version,
        window_days,
        bucket_days,
        language_filter
    ));
    if let Some(app) = c.app {
        let cache = app.home_stats_cache.lock().map_err(|_| full())?;
        if let Some((created, value)) = cache.get(&cache_key)
            && now().saturating_sub(*created) <= CACHE_TTL
        {
            return Ok(value.clone());
        }
    }
    let value = calculate(
        c,
        window_days,
        bucket_days,
        timezone,
        language_filter,
        repositories,
        visibility_version,
        scoped,
    )?;
    if let Some(app) = c.app {
        let mut cache = app.home_stats_cache.lock().map_err(|_| full())?;
        if cache.len() >= 64 {
            cache.retain(|_, (created, _)| now().saturating_sub(*created) <= CACHE_TTL);
        }
        cache.insert(cache_key, (now(), value.clone()));
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{repos, store::Connection};

    fn context<'a>(app: &'a App, db: &'a Connection, user: &str) -> R<Ctx<'a>> {
        Ok(Ctx {
            user: user.into(),
            cap: 5,
            app: Some(app),
            ..auth(db, &app.root, "")?
        })
    }

    #[test]
    fn stats_are_bounded_and_visibility_versioned() -> R<()> {
        let root = tempfile::tempdir()?;
        let app = App::open(root.path())?;
        let db = Connection::local(&app.root)?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES('alice','user')",
            [],
        )?;
        let alice = context(&app, &db, "alice")?;
        let repo = repos::create_repository(
            &alice,
            NewRepo {
                name: "stats".into(),
                ..Default::default()
            },
        )?;
        let stats = get_home_stats(
            &alice,
            HomeStatsQuery {
                window_days: 90,
                bucket_days: 7,
                timezone: "UTC".into(),
                ..Default::default()
            },
        )?;
        assert_eq!(stats.window_days, 90);
        assert_eq!(stats.bucket_days, 7);
        assert_eq!(stats.commit_trend.len(), 13);
        assert_eq!(stats.repositories, 1);
        assert!(!stats.visibility_version.is_empty());
        assert!(
            get_home_stats(
                &alice,
                HomeStatsQuery {
                    window_days: 366,
                    ..Default::default()
                }
            )
            .is_err()
        );
        assert!(repo.id.len() > 10);
        Ok(())
    }
}
