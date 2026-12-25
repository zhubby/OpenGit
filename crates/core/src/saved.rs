// [INPUT]: 用户保存的代码搜索条件、名称和分页请求
// [OUTPUT]: 当前用户的查询定义或按当前权限执行的搜索结果
// [POS]: 查询只保存条件，不保存结果，每次运行复核仓库权限
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{discovery, git, store::*};
use serde::{Deserialize, Serialize};

const MAX_BODY: usize = 64 * 1024;

#[derive(Serialize, Deserialize)]
struct ResourceSavedBody {
    kind: String,
    resources: SearchResourcesRequest,
}

fn row(r: &Row) -> R<SavedSearch> {
    let body = r.get::<_, String>(1)?;
    let (search, resources) = match serde_json::from_str::<ResourceSavedBody>(&body) {
        Ok(saved) if saved.kind == "resources" => (None, Some(saved.resources)),
        _ => (Some(decode(&body)?), None),
    };
    Ok(SavedSearch {
        name: r.get(0)?,
        search,
        version: r.get(2)?,
        updated: r.get(3)?,
        resources,
    })
}

fn query(c: &Ctx, name: &str) -> R<SavedSearch> {
    c.db.query_row(
        "SELECT name,body,version,updated FROM saved_searches WHERE login=? AND name=?",
        params![c.user, name],
        row,
    )
}

fn normalized(c: &Ctx, mut search: CodeSearch) -> R<CodeSearch> {
    search.after = 0;
    search.limit = 0;
    discovery::validate_search(&search)?;
    let mut repos = Vec::with_capacity(search.repos.len());
    for key in search.repos {
        repos.push(c.repo(&key, 1)?.id);
    }
    repos.sort_unstable();
    repos.dedup();
    search.repos = repos;
    Ok(search)
}

fn normalized_resources(c: &Ctx, mut request: SearchResourcesRequest) -> R<SearchResourcesRequest> {
    ensure!(
        (1..=512).contains(&request.query.len())
            && !request.query.contains(['\0', '\n', '\r'])
            && request.cursor.is_empty(),
        bad("resource search condition")
    );
    ensure!(
        request.repos.len() <= 200
            && request
                .repos
                .iter()
                .all(|key| !key.contains(['\0', '\n', '\r'])),
        bad("repository count or repository key")
    );
    ensure!(
        !request.revision.starts_with("refs/notes/"),
        bad("revision")
    );
    git::validate_revision(&request.revision)?;
    if request.revision.is_empty() {
        request.revision = "HEAD".into();
    }
    discovery::valid_path(&request.path)?;
    let kinds = if request.kinds.is_empty() {
        Vec::new()
    } else {
        request
            .kinds
            .iter()
            .map(|kind| {
                let kind = kind.to_ascii_lowercase();
                if kind == "mr" {
                    "merge_request".to_owned()
                } else {
                    kind
                }
            })
            .collect::<Vec<_>>()
    };
    ensure!(
        kinds.iter().all(|kind| matches!(
            kind.as_str(),
            "repository" | "code" | "issue" | "merge_request" | "release" | "wiki" | "snippet"
        )),
        bad("invalid search kind")
    );
    let mut repos = Vec::with_capacity(request.repos.len());
    for key in request.repos {
        repos.push(c.repo(&key, 1)?.id);
    }
    repos.sort_unstable();
    repos.dedup();
    request.repos = repos;
    request.kinds = kinds;
    request.cursor.clear();
    request.limit = 0;
    Ok(request)
}

pub(crate) fn save_search(c: &Ctx, input: SavedSearch) -> R<SavedSearch> {
    c.unrestricted()?;
    let name = name(&input.name)?;
    ensure!(
        (0..i64::MAX).contains(&input.version),
        bad("search version")
    );
    ensure!(
        input.search.is_some() ^ input.resources.is_some(),
        bad("exactly one search condition")
    );
    let (search, resources, body) = if let Some(search) = input.search {
        let search = normalized(c, search)?;
        let body = encode(&search)?;
        (Some(search), None, body)
    } else {
        let resources =
            normalized_resources(c, input.resources.ok_or_else(|| bad("search condition"))?)?;
        let body = encode(&ResourceSavedBody {
            kind: "resources".into(),
            resources: resources.clone(),
        })?;
        (None, Some(resources), body)
    };
    ensure!(body.len() <= MAX_BODY, full());
    let updated = now();
    let version = if input.version == 0 {
        c.db.execute(
            "INSERT INTO saved_searches(login,name,body,version,updated) VALUES(?,?,?,1,?)",
            params![c.user, name, body, updated],
        )?;
        1
    } else {
        ensure!(
            c.db.execute(
                "UPDATE saved_searches SET body=?,version=version+1,updated=? WHERE login=? AND name=? AND version=?",
                params![body, updated, c.user, name, input.version],
            )? == 1,
            stale()
        );
        input.version + 1
    };
    Ok(SavedSearch {
        name,
        search,
        version,
        updated,
        resources,
    })
}

pub(crate) fn get_saved_search(c: &Ctx, input: SearchKey) -> R<SavedSearch> {
    c.unrestricted()?;
    query(c, &name(&input.name)?)
}

pub(crate) fn list_saved_searches(c: &Ctx, input: SearchPage) -> R<SavedSearches> {
    c.unrestricted()?;
    let after = if input.after.is_empty() {
        String::new()
    } else {
        name(&input.after)?
    };
    // 规范化后最多 200 个 32 字节 ID、4 KiB 路径和各 512 字节的关键词与版本。
    // 按 protobuf 编码，每页 200 个定义仍低于默认的 4 MiB 解码上限。
    Ok(SavedSearches {
        searches: list(
            c.db,
            "SELECT name,body,version,updated FROM saved_searches WHERE login=? AND name>? ORDER BY name LIMIT ?",
            params![c.user, after, limit(input.limit)],
            row,
        )?,
    })
}

pub(crate) fn run_saved_search(c: &Ctx, input: SearchRun) -> R<SearchResults> {
    c.unrestricted()?;
    ensure!(input.after >= 0, bad("search offset"));
    let saved = query(c, &name(&input.name)?)?;
    let mut search = saved.search.ok_or_else(|| bad("search condition"))?;
    search.after = input.after;
    search.limit = input.limit;
    discovery::search_code(c, search)
}

pub(crate) fn run_saved_resources_search(
    c: &Ctx,
    input: SearchResourcesRun,
) -> R<SearchResourcesResults> {
    c.unrestricted()?;
    ensure!(input.limit >= 0, bad("search limit"));
    let saved = query(c, &name(&input.name)?)?;
    let mut request = saved
        .resources
        .ok_or_else(|| bad("saved search is not a resource search"))?;
    request.cursor = input.cursor;
    request.limit = input.limit;
    discovery::search_resources(c, request)
}

pub(crate) fn delete_saved_search(c: &Ctx, input: SearchKey) -> R<Empty> {
    c.unrestricted()?;
    let name = name(&input.name)?;
    ensure!(
        c.db.execute(
            "DELETE FROM saved_searches WHERE login=? AND name=?",
            params![c.user, name],
        )? == 1,
        absent()
    );
    Ok(Empty {})
}
