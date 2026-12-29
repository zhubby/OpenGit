// [INPUT]: 当前账号可见的一页仓库、派生关系、星标偏好、推送和建仓事件、默认分支
// [OUTPUT]: 授权范围内的直接上游 ID、星标总数、最近推送时间、按提交缓存的主要语言及 LFS 用量
// [POS]: 仅在仓库详情和列表查询返回前补齐摘要，不改变仓库版本和分页游标
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, path_rules, store::*};
use git2::{Oid, Repository as Bare, Tree};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    sync::Mutex,
};

const UNKNOWN: &str = "Unknown";

pub(crate) fn populate(c: &Ctx, repositories: &mut [Repository]) -> R<()> {
    if repositories.is_empty() {
        return Ok(());
    }
    // 只统计已通过权限检查的当前页。按事件序号倒序查找可直接利用 event_repo 索引。
    let ids = repositories.iter().map(|r| &r.id).collect::<Vec<_>>();
    let source = c.db.dialect(
        "SELECT value FROM json_each(?)",
        "SELECT jsonb_array_elements_text(?::jsonb)",
    );
    let lfs_bytes = c.db.dialect(
        "coalesce((SELECT sum(size) FROM lfs_objects WHERE repo=repo_id),0)",
        "coalesce((SELECT sum(size) FROM lfs_objects WHERE repo=repo_id),0)::bigint",
    );
    let sql = format!(
        "WITH page(repo_id) AS ({source})
         SELECT repo_id,
            (SELECT count(*) FROM prefs WHERE repo=repo_id AND star),
            coalesce((SELECT created FROM events
                      WHERE repo=repo_id AND action IN ('push','repository.created')
                      ORDER BY id DESC LIMIT 1),0),
            (SELECT count(*) FROM lfs_objects WHERE repo=repo_id),
            {lfs_bytes},
            EXISTS(SELECT 1 FROM path_rules WHERE repo=repo_id AND action='read'),
            coalesce((SELECT upstream FROM forks WHERE repo=repo_id),'')
         FROM page"
    );
    let mut summaries = list(c.db, &sql, params![encode(&ids)?], |row| {
        Ok((
            row.get::<_, String>(0)?,
            (
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, bool>(5)?,
                row.get::<_, String>(6)?,
            ),
        ))
    })?
    .into_iter()
    .collect::<HashMap<_, _>>();
    let can_read_code = c.require("code:read").is_ok();
    for repo in repositories {
        let (stars, updated, lfs_objects, lfs_bytes, has_rules, upstream) =
            summaries.remove(&repo.id).ok_or_else(absent)?;
        // Ctx::access 已复核账号对上游的读取权限。限制到单仓的令牌不能读取上游。
        repo.upstream_id = if c.scope.is_empty() {
            upstream
        } else {
            String::new()
        };
        repo.stars = stars;
        repo.updated = updated;
        // LFS 用量属于仓库运营信息，仅仓库维护者及管理员可见，避免把私有对象
        // 数量暴露给普通读取者。quota 字段仍按原有仓库投影返回。
        if repo.role >= 4 {
            repo.lfs_objects = lfs_objects;
            repo.lfs_bytes = lfs_bytes;
        } else {
            repo.lfs_objects = 0;
            repo.lfs_bytes = 0;
        }
        // 路径受限时不能从共享缓存推断受限目录的内容。维护中或空仓也不阻断整页。
        let readable = can_read_code
            && repo.deleted == 0
            && !(has_rules && path_rules::has_rules(c, repo, "read")?);
        repo.language = if readable {
            language(c, repo).unwrap_or(UNKNOWN)
        } else {
            UNKNOWN
        }
        .into();
    }
    Ok(())
}

#[derive(Default)]
pub(crate) struct LanguageCache {
    entries: Mutex<Entries>,
}

#[derive(Default)]
struct Entries {
    languages: HashMap<Oid, &'static str>,
    order: VecDeque<Oid>,
}

impl LanguageCache {
    fn resolve(&self, bare: &Bare, head: Oid) -> R<&'static str> {
        if let Some(&language) = self
            .entries
            .lock()
            .map_err(|_| full())?
            .languages
            .get(&head)
        {
            return Ok(language);
        }
        // 不在缓存锁内读取 Git 对象。并发扫描同一个提交时只入队一次。
        let language = classify(bare, head)?;
        let mut entries = self.entries.lock().map_err(|_| full())?;
        if entries.languages.insert(head, language).is_none() {
            entries.order.push_back(head);
            if entries.order.len() > 8192
                && let Some(oldest) = entries.order.pop_front()
            {
                entries.languages.remove(&oldest);
            }
        }
        Ok(language)
    }
}

fn language(c: &Ctx, repo: &Repository) -> R<&'static str> {
    let _access = c.app.map(|app| app.upkeep.access(&repo.id)).transpose()?;
    let bare = Bare::open_bare(git::path(c, repo))?;
    let head = opengit_git::current(&bare, &format!("refs/heads/{}", repo.branch))?;
    if head.is_zero() {
        return Ok(UNKNOWN);
    }
    match c.app {
        Some(app) => app.languages.resolve(&bare, head),
        None => classify(&bare, head),
    }
}

/// Counts recognized files on a visible repository's default branch. The
/// caller decides whether path rules permit the aggregate to be exposed.
pub(crate) fn language_distribution(
    c: &Ctx,
    repo: &Repository,
) -> R<(BTreeMap<String, i64>, bool)> {
    let _access = c.app.map(|app| app.upkeep.access(&repo.id)).transpose()?;
    let bare = Bare::open_bare(git::path(c, repo))?;
    let head = opengit_git::current(&bare, &format!("refs/heads/{}", repo.branch))?;
    if head.is_zero() {
        return Ok((BTreeMap::new(), false));
    }
    let mut remaining = 20_000;
    let mut counts = BTreeMap::new();
    visit(
        &bare,
        &bare.find_commit(head)?.tree()?,
        0,
        &mut remaining,
        &mut counts,
    )?;
    Ok((
        counts
            .into_iter()
            .map(|(language, count)| (language.to_owned(), count as i64))
            .collect(),
        remaining == 0,
    ))
}

fn classify(bare: &Bare, head: Oid) -> R<&'static str> {
    let mut counts = BTreeMap::new();
    let mut remaining = 20_000;
    visit(
        bare,
        &bare.find_commit(head)?.tree()?,
        0,
        &mut remaining,
        &mut counts,
    )?;
    // 仅在没有识别出其他源码时使用 Markdown。同票按语言名排序，结果与遍历顺序无关。
    let fallback = if counts.remove("Markdown").is_some() {
        "Markdown"
    } else {
        UNKNOWN
    };
    Ok(counts
        .into_iter()
        .max_by_key(|(_, n)| *n)
        .map_or(fallback, |(name, _)| name))
}

fn visit(
    bare: &Bare,
    tree: &Tree<'_>,
    depth: usize,
    remaining: &mut usize,
    counts: &mut BTreeMap<&'static str, usize>,
) -> R<()> {
    if depth >= 128 {
        return Ok(());
    }
    for entry in tree.iter() {
        if *remaining == 0 {
            break;
        }
        *remaining -= 1;
        let Ok(name) = entry.name() else { continue };
        match entry.filemode() {
            0o040000
                if !matches!(
                    name,
                    "node_modules" | "vendor" | "target" | "dist" | "build" | ".next"
                ) =>
            {
                visit(
                    bare,
                    &bare.find_tree(entry.id())?,
                    depth + 1,
                    remaining,
                    counts,
                )?;
            }
            0o100644 | 0o100755 => {
                if let Some(language) = file_language(name) {
                    *counts.entry(language).or_default() += 1;
                }
            }
            _ => (),
        }
    }
    Ok(())
}

pub(crate) fn file_language(name: &str) -> Option<&'static str> {
    let (_, ext) = name.rsplit_once('.')?;
    Some(match ext.to_ascii_lowercase().as_str() {
        "rs" => "Rust",
        "ts" | "tsx" | "mts" | "cts" => "TypeScript",
        "js" | "jsx" | "mjs" | "cjs" => "JavaScript",
        "py" | "pyi" | "pyw" => "Python",
        "go" => "Go",
        "java" => "Java",
        "c" | "h" => "C",
        "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" => "C++",
        "cs" => "C#",
        "md" | "markdown" | "mdx" => "Markdown",
        "sh" | "bash" | "zsh" | "fish" => "Shell",
        "css" | "scss" | "sass" => "CSS",
        "html" | "htm" => "HTML",
        "vue" => "Vue",
        "swift" => "Swift",
        "kt" | "kts" => "Kotlin",
        "php" => "PHP",
        "rb" => "Ruby",
        "dart" => "Dart",
        "lua" => "Lua",
        "zig" => "Zig",
        _ => return None,
    })
}

#[cfg(test)]
#[path = "repository_summary_tests.rs"]
mod tests;
