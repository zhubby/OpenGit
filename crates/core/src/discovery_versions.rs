// [INPUT]: 可见仓库、Git 版本引用、发布记录和来源核验请求
// [OUTPUT]: 按作者邮箱关联平台账号的版本比较和发布说明，以及发布来源证明
// [POS]: 复用 discovery 的路径校验与权限边界，所有提交和文件结果按当前会话复核
// [PROTOCOL]: Update this header, then check AGENTS.md

use crate::{discovery::*, git, releases, signatures, store::*};
use git2::{DiffOptions, Oid, Patch, Repository as Bare, Tree};
use std::path::Path;

const MAX_BLOB: usize = 2 * 1024 * 1024;

fn entry(tree: &Tree<'_>, path: &str) -> R<Option<(Oid, i32)>> {
    match tree.get_path(Path::new(path)) {
        Ok(entry) => Ok(Some((entry.id(), entry.filemode()))),
        Err(e) if e.code() == git2::ErrorCode::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn commits(
    db: &Connection,
    bare: &Bare,
    base: Option<Oid>,
    head: Oid,
    path: &str,
    mut skip: i64,
    max: usize,
) -> R<(Vec<VersionCommit>, bool)> {
    let mut walk = bare.revwalk()?;
    walk.push(head)?;
    if let Some(base) = base {
        walk.hide(base)?;
    }
    let mut commits = Vec::new();
    let mut authors = crate::code::CommitAuthors::default();
    for id in walk {
        let commit = bare.find_commit(id?)?;
        if !path.is_empty() {
            let old = if commit.parent_count() == 0 {
                None
            } else {
                entry(&commit.parent(0)?.tree()?, path)?
            };
            if entry(&commit.tree()?, path)? == old {
                continue;
            }
        }
        if skip > 0 {
            skip -= 1;
            continue;
        }
        if commits.len() == max {
            return Ok((commits, true));
        }
        commits.push(VersionCommit {
            oid: commit.id().to_string(),
            author_login: authors
                .login(db, commit.author().email().unwrap_or_default())?
                .unwrap_or_default(),
            author: commit
                .author()
                .name()
                .unwrap_or_default()
                .chars()
                .take(128)
                .collect(),
            summary: commit
                .summary()
                .ok()
                .flatten()
                .unwrap_or_default()
                .chars()
                .take(512)
                .collect(),
            created: commit.time().seconds(),
        });
    }
    Ok((commits, false))
}

pub(crate) fn compare_versions(c: &Ctx, request: VersionComparisonQuery) -> R<VersionComparison> {
    let repo = c.repo(&request.repo, 1)?;
    valid_path(&request.path)?;
    ensure!(
        !crate::path_rules::has_rules(c, &repo, "read")?,
        blocked("version comparison is unavailable while path rules are active")
    );
    crate::path_rules::guard_scope(c, &repo, &request.path, "read")?;
    ensure!(
        request.after >= 0 && request.file_after >= 0,
        bad("negative offset")
    );
    let dir = git::path(c, &repo);
    let bare = Bare::open_bare(&dir)?;
    let base = (!request.base.is_empty())
        .then(|| git::resolve(&dir, &request.base))
        .transpose()?;
    let base_id = base.as_deref().map(Oid::from_str).transpose()?;
    let head = git::resolve(&dir, &request.head)?;
    let head_id = head.parse()?;
    let max = limit(request.limit) as usize;
    let (commits, truncated) = commits(
        c.db,
        &bare,
        base_id,
        head_id,
        &request.path,
        request.after,
        max,
    )?;
    let old = base_id.map(|id| bare.find_commit(id)?.tree()).transpose()?;
    let new = bare.find_commit(head_id)?.tree()?;
    let mut options = DiffOptions::new();
    options.max_size(MAX_BLOB as i64);
    if !request.path.is_empty() {
        options.disable_pathspec_match(true).pathspec(&request.path);
    }
    let diff = bare.diff_tree_to_tree(old.as_ref(), Some(&new), Some(&mut options))?;
    let mut files = Vec::new();
    let mut files_truncated = false;
    for (index, delta) in diff.deltas().enumerate().skip(request.file_after as usize) {
        if files.len() == max {
            files_truncated = true;
            break;
        }
        let path = delta
            .new_file()
            .path()
            .or_else(|| delta.old_file().path())
            .ok_or_else(absent)?;
        let (_, additions, deletions) = Patch::from_diff(&diff, index)?
            .map(|p| p.line_stats())
            .transpose()?
            .unwrap_or_default();
        let path = path.to_string_lossy();
        ensure!(path.len() <= 4096, full());
        if crate::path_rules::check(c, &repo, &path, "read").is_err() {
            continue;
        }
        files.push(VersionFile {
            path: path.into_owned(),
            additions: additions as i64,
            deletions: deletions as i64,
        });
    }
    Ok(VersionComparison {
        base: base.unwrap_or_default(),
        head,
        next: request.after + commits.len() as i64,
        commits,
        truncated,
        next_file: request.file_after + files.len() as i64,
        files,
        files_truncated,
    })
}

fn target(dir: &Path, release: &Release) -> R<String> {
    let key = format!("refs/tags/{}", release.tag);
    if release.draft && git::current_oid(dir, &key)? == git::ZERO {
        return git::resolve(dir, &release.target);
    }
    let oid = git::resolve(dir, &key)?;
    if release.draft {
        ensure!(
            release.target.is_empty() || oid == git::resolve(dir, &release.target)?,
            blocked("release target differs from tag")
        );
    } else {
        ensure!(oid == release.oid, blocked("published tag changed"));
    }
    Ok(oid)
}

pub(crate) fn generate_release_notes(c: &Ctx, key: ReleaseKey) -> R<ReleaseNotes> {
    c.require_any(&["search:read", "code:read"])?;
    let repo = c.repo(&key.repo, 1)?;
    ensure!(
        !crate::path_rules::has_rules(c, &repo, "read")?,
        blocked("release notes are unavailable while path rules are active")
    );
    let current = releases::get_release(c, key)?;
    let dir = git::path(c, &repo);
    let oid = target(&dir, &current)?;
    let releases = releases::list_releases(
        c,
        Repo {
            repo: repo.id.clone(),
        },
    )?
    .releases;
    let mut candidates = releases
        .into_iter()
        .skip_while(|r| !current.draft && r.tag != current.tag);
    let previous = candidates.find(|r| !r.draft && r.tag != current.tag);
    let base = previous.as_ref().map(|r| target(&dir, r)).transpose()?;
    let (commits, truncated) = commits(
        c.db,
        &Bare::open_bare(&dir)?,
        base.as_deref().map(Oid::from_str).transpose()?,
        oid.parse()?,
        "",
        0,
        MAX_HITS,
    )?;
    let title = if current.name.is_empty() {
        &current.tag
    } else {
        &current.name
    };
    let mut body = format!("## {}\n\n", title.chars().take(256).collect::<String>());
    for commit in &commits {
        body.push_str(&format!("- {} {}\n", &commit.oid[..12], commit.summary));
    }
    if commits.is_empty() {
        body.push_str("- 无新增提交\n");
    }
    if truncated {
        body.push_str("\n仅列出前 200 个提交。\n");
    }
    Ok(ReleaseNotes {
        repo: format!("{}/{}", repo.owner, repo.name),
        tag: current.tag,
        previous: previous.map(|r| r.tag).unwrap_or_default(),
        target: oid,
        body,
        commits,
        truncated,
    })
}

pub(crate) fn get_release_provenance(c: &Ctx, key: ReleaseKey) -> R<ReleaseProvenance> {
    c.require_any(&["search:read", "code:read"])?;
    c.require_any(&["search:read", "issues:read"])?;
    let repo = c.repo(&key.repo, 1)?;
    ensure!(
        !crate::path_rules::has_rules(c, &repo, "read")?,
        blocked("release provenance is unavailable while path rules are active")
    );
    let release = releases::get_release(c, key)?;
    ensure!(!release.draft, blocked("unpublished release"));
    let dir = git::path(c, &repo);
    let oid = target(&dir, &release)?;
    let verify = |revision| {
        signatures::verify_signature(
            c,
            CodeQuery {
                repo: repo.id.clone(),
                revision,
                ..Default::default()
            },
        )
    };
    let signature = verify(oid.clone())?;
    let tag_signature = verify(format!("refs/tags/{}", release.tag))?;
    let assets = releases::list_assets(
        c,
        ReleaseKey {
            repo: repo.id.clone(),
            tag: release.tag.clone(),
        },
    )?
    .assets;
    let checks: Vec<Check> = jsons(
        c.db,
        "SELECT body FROM checks WHERE repo=? AND oid=? ORDER BY name,issuer",
        params![repo.id, oid],
    )?;
    let verified = (signature.verified || tag_signature.verified)
        && checks.iter().all(|check| check.status == "success");
    let provenance = ReleaseProvenance {
        repo: format!("{}/{}", repo.owner, repo.name),
        tag: release.tag,
        oid,
        target: release.target,
        author: release.author,
        created: release.created,
        published: release.published,
        verified,
        tag_oid: tag_signature.oid.clone(),
        tag_signature: Some(tag_signature),
        signature: Some(signature),
        assets,
        checks,
    };
    ensure!(
        prost::Message::encoded_len(&provenance) <= 4 * 1024 * 1024,
        full()
    );
    Ok(provenance)
}
