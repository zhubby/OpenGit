// [INPUT]: 管理员的搜索索引状态查询和全量重建请求
// [OUTPUT]: 排除覆盖标记的文档计数、符号索引健康状态与可恢复的 search.index 平台任务
// [POS]: 搜索索引管理 API。所有仓库状态来自当前 Git 默认分支，任务复用统一调度器
// [PROTOCOL]: Update this header, then check AGENTS.md

use crate::{git, platform_tasks, store::*};

fn current_revision(c: &Ctx<'_>, repo: &Repository) -> Option<String> {
    git::resolve(&git::path(c, repo), &format!("refs/heads/{}", repo.branch)).ok()
}

fn visible_state(stored: &str, indexed_revision: &str, current_revision: &str) -> String {
    if stored == "ready" && !current_revision.is_empty() && indexed_revision != current_revision {
        "stale".into()
    } else {
        stored.into()
    }
}

fn latest_task_id(c: &Ctx<'_>, repo: &str) -> R<String> {
    let rows = c.db.rows(
        "SELECT id,payload FROM platform_tasks WHERE kind=? ORDER BY created DESC",
        params!["search.index"],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    for (id, payload) in rows {
        let value: serde_json::Value = match decode(&payload) {
            Ok(value) => value,
            Err(_) => continue,
        };
        if value.get("repo").and_then(serde_json::Value::as_str) == Some(repo) {
            return Ok(id);
        }
    }
    Ok(String::new())
}

fn status(c: &Ctx<'_>, repo: &Repository) -> R<SearchIndexStatus> {
    let current = current_revision(c, repo).unwrap_or_default();
    let row =
        c.db.query_row(
            "SELECT revision,state,indexed_at,updated,error,symbols_ready,symbols_partial
             FROM search_index_revisions WHERE repo=?",
            [&repo.id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, bool>(5)?,
                    row.get::<_, bool>(6)?,
                ))
            },
        )
        .optional()?;
    let (revision, mut state, indexed_at, updated, error, ready, partial) = row.unwrap_or((
        current.clone(),
        "missing".into(),
        0,
        0,
        String::new(),
        false,
        false,
    ));
    state = visible_state(&state, &revision, &current);
    let documents = if revision.is_empty() {
        0
    } else {
        c.db.query_row(
            "SELECT COUNT(*) FROM search_documents WHERE repo=? AND revision=? AND (kind<>'code' OR number>0)",
            params![repo.id, revision],
            |row| row.get::<_, i64>(0),
        )?
    };
    let symbols_ready = ready && state == "ready" && !current.is_empty();
    let symbols = if symbols_ready {
        c.db.query_row(
            "SELECT COUNT(*) FROM search_symbols WHERE repo=? AND revision=?",
            params![repo.id, revision],
            |row| row.get::<_, i64>(0),
        )?
    } else {
        0
    };
    Ok(SearchIndexStatus {
        symbols,
        symbols_ready,
        symbols_partial: symbols_ready && partial,
        repo: format!("{}/{}", repo.owner, repo.name),
        revision,
        state,
        indexed_at,
        updated,
        error,
        documents,
        task_id: latest_task_id(c, &repo.id)?,
    })
}

fn by_key(c: &Ctx<'_>, key: &str) -> R<Repository> {
    c.lookup(key)
}

pub(crate) fn get_search_index_status(
    c: &Ctx<'_>,
    input: SearchIndexQuery,
) -> R<SearchIndexStatuses> {
    ensure!(input.after >= 0, bad("invalid index cursor"));
    let after = input.after;
    if !input.repo.is_empty() {
        let repo = by_key(c, &input.repo)?;
        return Ok(SearchIndexStatuses {
            indexes: vec![status(c, &repo)?],
            ..Default::default()
        });
    }
    let size = limit(input.limit);
    let rows = c.db.rows(
        "SELECT rowid,body FROM repos WHERE rowid>? ORDER BY rowid LIMIT ?",
        params![after, size + 1],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
    )?;
    let truncated = rows.len() > size as usize;
    let rows = rows.into_iter().take(size as usize).collect::<Vec<_>>();
    let next = rows.last().map(|(rowid, _)| *rowid).unwrap_or(after);
    let indexes = rows
        .into_iter()
        .map(|(_, body)| {
            let repo: Repository = decode(&body)?;
            status(c, &repo)
        })
        .collect::<R<Vec<_>>>()?;
    Ok(SearchIndexStatuses {
        indexes,
        next: if truncated { next } else { 0 },
        truncated,
    })
}

pub(crate) fn rebuild_search_index(
    c: &Ctx<'_>,
    input: SearchIndexRebuild,
) -> R<SearchIndexRebuildResult> {
    ensure!(
        input.all || !input.repo.is_empty(),
        bad("repo or all is required")
    );
    ensure!(
        !input.all || input.repo.is_empty(),
        bad("repo cannot be set with all")
    );
    let repos = if input.all {
        jsons::<Repository, _>(c.db, "SELECT body FROM repos ORDER BY rowid", [])?
            .into_iter()
            .filter(|repo| repo.deleted == 0)
            .collect::<Vec<_>>()
    } else {
        vec![by_key(c, &input.repo)?]
    };
    let mut task_ids = Vec::new();
    for repo in repos {
        ensure!(repo.deleted == 0, absent());
        let Some(revision) = current_revision(c, &repo) else {
            continue;
        };
        let task_id = platform_tasks::enqueue_search_index_rebuild(c, &repo, &revision)?;
        task_ids.push(task_id);
    }
    Ok(SearchIndexRebuildResult {
        submitted: task_ids.len() as i64,
        task_ids,
    })
}

#[cfg(test)]
mod tests {
    use super::visible_state;

    #[test]
    fn marks_ready_revision_as_stale_after_default_branch_moves() {
        assert_eq!(visible_state("ready", "old", "new"), "stale");
        assert_eq!(visible_state("ready", "same", "same"), "ready");
        assert_eq!(visible_state("building", "old", "new"), "building");
        assert_eq!(visible_state("missing", "", "new"), "missing");
    }
}
