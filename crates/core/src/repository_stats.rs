// [INPUT]: 已授权仓库、默认分支 Git 快照和提交历史
// [OUTPUT]: 仓库文件、文本行、字节、语言分布及提交增删趋势
// [POS]: 仓库代码统计 RPC，所有读取受仓库权限、路径规则和有界扫描保护
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, path_rules, repository_summary, store::*};
use git2::{DiffOptions, ObjectType, Oid, Repository as Bare, Tree};
use std::collections::BTreeMap;
use std::path::Path;

const MAX_ENTRIES: usize = 20_000;
const MAX_COMMITS: usize = 2_000;
const WINDOW_SECONDS: i64 = 90 * 24 * 60 * 60;
const BUCKET_SECONDS: i64 = 7 * 24 * 60 * 60;
const BUCKETS: usize = 13;
const MAX_BLOB: i64 = 2 * 1024 * 1024;

fn visit_tree(
    bare: &Bare,
    tree: &Tree<'_>,
    prefix: &Path,
    files: &mut i64,
    text_files: &mut i64,
    lines: &mut i64,
    bytes: &mut i64,
    languages: &mut BTreeMap<String, RepositoryLanguageStat>,
    remaining: &mut usize,
    truncated: &mut bool,
) -> R<()> {
    for entry in tree.iter() {
        if *remaining == 0 {
            return Ok(());
        }
        *remaining -= 1;
        let name = entry.name()?;
        let path = prefix.join(name);
        match entry.kind() {
            Some(ObjectType::Tree) => visit_tree(
                bare,
                &bare.find_tree(entry.id())?,
                &path,
                files,
                text_files,
                lines,
                bytes,
                languages,
                remaining,
                truncated,
            )?,
            Some(ObjectType::Blob) => {
                *files += 1;
                let blob = bare.find_blob(entry.id())?;
                let content = blob.content();
                // Git LFS pointers describe an external object and are excluded from
                // source line and byte totals. The pointer itself remains a file.
                let is_lfs_pointer = content.len() <= 1024
                    && content.starts_with(b"version https://git-lfs.github.com/spec/v1\n")
                    && content.windows(7).any(|w| w == b"oid sha");
                if !blob.is_binary() && !is_lfs_pointer && content.len() as i64 <= MAX_BLOB {
                    *text_files += 1;
                    *lines += line_count(content);
                    *bytes += content.len() as i64;
                    if let Some(language) =
                        path.to_str().and_then(repository_summary::file_language)
                    {
                        let stat = languages.entry(language.to_owned()).or_insert_with(|| {
                            RepositoryLanguageStat {
                                language: language.to_owned(),
                                ..Default::default()
                            }
                        });
                        stat.files += 1;
                        stat.lines += line_count(content);
                        stat.bytes += content.len() as i64;
                    }
                } else if !blob.is_binary() && !is_lfs_pointer && content.len() as i64 > MAX_BLOB {
                    *truncated = true;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn line_count(content: &[u8]) -> i64 {
    if content.is_empty() {
        0
    } else {
        content.iter().filter(|byte| **byte == b'\n').count() as i64
            + i64::from(!content.ends_with(b"\n"))
    }
}

fn trend(bare: &Bare, head: Oid, now: i64) -> R<(Vec<RepositoryCodeTrend>, i64, i64, bool)> {
    let from = now - WINDOW_SECONDS;
    let mut buckets = vec![RepositoryCodeTrend::default(); BUCKETS];
    for index in 0..BUCKETS {
        buckets[index].start = from + index as i64 * BUCKET_SECONDS;
        buckets[index].end = (buckets[index].start + BUCKET_SECONDS).min(now);
    }
    let mut walk = bare.revwalk()?;
    walk.push(head)?;
    walk.set_sorting(git2::Sort::TIME)?;
    let mut truncated = false;
    for (visited, oid) in walk.enumerate() {
        if visited >= MAX_COMMITS {
            truncated = true;
            break;
        }
        let commit = bare.find_commit(oid?)?;
        let timestamp = commit.author().when().seconds();
        if timestamp < from {
            break;
        }
        if timestamp >= now {
            continue;
        }
        let index = ((timestamp - from) / BUCKET_SECONDS) as usize;
        if index >= buckets.len() {
            continue;
        }
        let old = commit.parent(0).ok().and_then(|parent| parent.tree().ok());
        let new = commit.tree()?;
        let mut options = DiffOptions::new();
        options.max_size(MAX_BLOB);
        let diff = bare.diff_tree_to_tree(old.as_ref(), Some(&new), Some(&mut options))?;
        let stats = diff.stats()?;
        buckets[index].additions += stats.insertions() as i64;
        buckets[index].deletions += stats.deletions() as i64;
        buckets[index].commits += 1;
    }
    let additions = buckets.iter().map(|item| item.additions).sum();
    let deletions = buckets.iter().map(|item| item.deletions).sum();
    Ok((buckets, additions, deletions, truncated))
}

pub fn get_repository_code_stats(c: &Ctx, x: Repo) -> R<RepositoryCodeStats> {
    let repo = c.repo(&x.repo, 1)?;
    ensure!(
        !path_rules::has_rules(c, &repo, "read")?,
        blocked("code statistics are unavailable while path rules are active")
    );
    let bare = Bare::open_bare(git::path(c, &repo))?;
    let head = opengit_git::current(&bare, &format!("refs/heads/{}", repo.branch))?;
    if head.is_zero() {
        return Ok(RepositoryCodeStats {
            repo: repo.id,
            branch: repo.branch,
            ..Default::default()
        });
    }
    let mut files = 0;
    let mut text_files = 0;
    let mut lines = 0;
    let mut bytes = 0;
    let mut languages = BTreeMap::new();
    let mut remaining = MAX_ENTRIES;
    let mut tree_truncated = false;
    visit_tree(
        &bare,
        &bare.find_commit(head)?.tree()?,
        Path::new(""),
        &mut files,
        &mut text_files,
        &mut lines,
        &mut bytes,
        &mut languages,
        &mut remaining,
        &mut tree_truncated,
    )?;
    let sampled = remaining == 0;
    let (trend, additions, deletions, trend_truncated) = trend(&bare, head, now())?;
    Ok(RepositoryCodeStats {
        repo: repo.id,
        branch: repo.branch,
        files,
        text_files,
        lines,
        bytes,
        additions,
        deletions,
        languages: languages.into_values().collect(),
        trend,
        sampled,
        truncated: sampled || tree_truncated || trend_truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{code, repos};

    fn account<'a>(app: &'a App, db: &'a Connection, user: &str) -> R<Ctx<'a>> {
        Ok(Ctx {
            user: user.to_owned(),
            cap: 5,
            app: Some(app),
            ..auth(db, &app.root, "")?
        })
    }

    #[test]
    fn counts_text_languages_and_skips_binary_and_lfs_content() -> R<()> {
        let root = tempfile::tempdir()?;
        let app = App::open(root.path())?;
        let db = Connection::local(&app.root)?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES('alice','user')",
            [],
        )?;
        let alice = account(&app, &db, "alice")?;
        let repo = repos::create_repository(
            &alice,
            NewRepo {
                name: "stats".into(),
                ..Default::default()
            },
        )?;
        let empty = get_repository_code_stats(
            &alice,
            Repo {
                repo: repo.id.clone(),
            },
        )?;
        assert_eq!(empty.files, 0);
        assert_eq!(empty.branch, "main");

        let lfs =
            b"version https://git-lfs.github.com/spec/v1\noid sha256:0123456789abcdef\nsize 42\n";
        code::commit_files(
            &alice,
            FileBatch {
                files: vec![
                    FileChange {
                        repo: repo.id.clone(),
                        branch: "main".into(),
                        path: "src/lib.rs".into(),
                        content: b"fn main() {}\n".to_vec(),
                        message: "seed stats".into(),
                        ..Default::default()
                    },
                    FileChange {
                        repo: repo.id.clone(),
                        branch: "main".into(),
                        path: "README.md".into(),
                        content: b"# Stats\n".to_vec(),
                        message: "seed stats".into(),
                        ..Default::default()
                    },
                    FileChange {
                        repo: repo.id.clone(),
                        branch: "main".into(),
                        path: "assets/data.bin".into(),
                        content: vec![0, 1, 2, 3],
                        message: "seed stats".into(),
                        ..Default::default()
                    },
                    FileChange {
                        repo: repo.id.clone(),
                        branch: "main".into(),
                        path: "assets/model.bin".into(),
                        content: lfs.to_vec(),
                        message: "seed stats".into(),
                        ..Default::default()
                    },
                ],
            },
        )?;
        fs::remove_file(alice.root.join("pending").join(&repo.id))?;

        let stats = get_repository_code_stats(&alice, Repo { repo: repo.id })?;
        assert_eq!(stats.files, 4);
        assert_eq!(stats.text_files, 2);
        assert_eq!(
            stats
                .languages
                .iter()
                .map(|item| item.language.as_str())
                .collect::<Vec<_>>(),
            ["Markdown", "Rust"]
        );
        assert_eq!(
            stats.languages.iter().map(|item| item.files).sum::<i64>(),
            2
        );
        assert_eq!(stats.trend.len(), BUCKETS);
        assert!(!stats.sampled);
        assert!(!stats.truncated);
        Ok(())
    }
}
