// [INPUT]: 评论和评审分页、凭证的显式授权、请求来源和主机可用空间
// [OUTPUT]: 协作、评审历史、队列查询与重试、受限令牌自查、代码与符号检索的逐操作授权、密码限流、限速、写入保护、导入任务审计与管理统计
// [POS]: 同时保护 gRPC、Git 和 LFS 入口，缓存不保存凭证明文
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Instant,
};

fn numeric(key: &str, default: u64) -> R<u64> {
    crate::config(key).map_or(Ok(default), |s| Ok(s.to_string_lossy().parse()?))
}

pub(crate) fn available(root: &Path) -> R<u64> {
    let fs = rustix::fs::statvfs(root)?;
    Ok(fs.f_bavail.saturating_mul(fs.f_frsize))
}

pub(crate) fn space(root: &Path, bytes: u64) -> R<()> {
    let reserve = numeric("MIN_FREE_BYTES", 64 * 1024 * 1024)?;
    ensure!(
        available(root)?.saturating_sub(reserve) >= bytes.max(1),
        full()
    );
    Ok(())
}

pub(crate) struct Limits {
    requests: Mutex<HashMap<String, (Instant, u64)>>,
    per_minute: u64,
    pub calls: AtomicU64,
    pub micros: AtomicU64,
    pub incoming: AtomicU64,
    pub outgoing: AtomicU64,
}
impl Limits {
    pub fn new() -> R<Self> {
        Ok(Self {
            requests: Default::default(),
            per_minute: numeric("RATE_PER_MINUTE", 6000)?,
            calls: Default::default(),
            micros: Default::default(),
            incoming: Default::default(),
            outgoing: Default::default(),
        })
    }
    pub fn count(&self, key: String) -> Result<(), Status> {
        if self.per_minute == 0 {
            return Ok(());
        }
        self.count_auth(key, self.per_minute)
    }
    pub fn count_auth(&self, key: String, limit: u64) -> Result<(), Status> {
        let mut requests = self.requests.lock().map_err(|_| full())?;
        if requests.len() >= 16384 {
            requests.retain(|_, (start, _)| start.elapsed().as_secs() < 60);
            if requests.len() >= 16384 && !requests.contains_key(&key) {
                return Err(full());
            }
        }
        let (start, count) = requests.entry(key).or_insert_with(|| (Instant::now(), 0));
        if start.elapsed().as_secs() >= 60 {
            *start = Instant::now();
            *count = 0;
        }
        if *count >= limit {
            return Err(Status::resource_exhausted("request rate exceeded"));
        }
        *count += 1;
        Ok(())
    }
}

impl App {
    pub fn allow_peer(&self, ip: IpAddr) -> bool {
        self.limits.count(format!("ip:{ip}")).is_ok()
    }
    pub(crate) fn peer<T>(&self, request: &Request<T>) -> Result<(), Status> {
        if request
            .remote_addr()
            .is_some_and(|addr| !self.allow_peer(addr.ip()))
        {
            return Err(Status::resource_exhausted("peer rate exceeded"));
        }
        Ok(())
    }
    pub(crate) fn record_request(&self, start: Instant) {
        self.limits.calls.fetch_add(1, Ordering::Relaxed);
        self.limits
            .micros
            .fetch_add(start.elapsed().as_micros() as u64, Ordering::Relaxed);
    }
}

const SCOPES: &[&str] = &[
    "code:read",
    "code:write",
    "issues:read",
    "issues:write",
    "reviews:write",
    "checks:write",
    "releases:read",
    "releases:write",
    "events:read",
    "tasks:read",
    "tasks:write",
];
pub(crate) fn validate(scopes: &[String]) -> R<()> {
    ensure!(
        scopes.len() <= SCOPES.len() && scopes.iter().all(|s| SCOPES.contains(&s.as_str())),
        bad("unknown token scope")
    );
    Ok(())
}

impl Ctx<'_> {
    pub(crate) fn require(&self, permission: &str) -> R<()> {
        if !self.permissions.is_empty() {
            ensure!(self.permissions.iter().any(|s| s == permission), denied());
        }
        Ok(())
    }
    pub(crate) fn authorize(&self, method: &str) -> R<()> {
        if matches!(
            method,
            "claim_platform_task"
                | "renew_platform_task"
                | "release_platform_task"
                | "complete_platform_task"
                | "fail_platform_task"
                | "is_platform_task_cancelled"
        ) {
            ensure!(
                (self.user.is_empty() && self.token.is_empty() && !self.service)
                    || (self.service && self.cap >= 5 && self.scope.is_empty()),
                denied()
            );
            return Ok(());
        }
        if self.permissions.is_empty() {
            return Ok(());
        }
        let permission = match method {
            "get_token_identity" | "get_repository" | "list_repositories" => return Ok(()),
            "create_forum_category"
            | "delete_forum_category"
            | "create_forum_topic"
            | "update_forum_topic"
            | "delete_forum_topic"
            | "create_forum_reply"
            | "update_forum_reply"
            | "delete_forum_reply" => "issues:write",
            "list_forum_categories"
            | "get_forum_topic"
            | "list_forum_topics"
            | "list_forum_replies" => "issues:read",
            "put_wiki_page" | "delete_wiki_page" | "restore_wiki_page" | "create_snippet"
            | "update_snippet" | "delete_snippet" => "code:write",
            "get_wiki_page"
            | "list_wiki_pages"
            | "list_wiki_history"
            | "get_snippet"
            | "list_snippets"
            | "list_snippet_versions" => "code:read",
            "read_code"
            | "get_repository_code_stats"
            | "verify_signature"
            | "search_code"
            | "search_symbols"
            | "compare_versions" => "code:read",
            // Unified search checks the scope required by each requested kind
            // inside the discovery handler, because a resource query may be
            // limited to issues, releases, or repositories.
            "search_resources" => return Ok(()),
            "get_search_index_status" | "rebuild_search_index" => {
                ensure!(self.admin, denied());
                return Ok(());
            }
            "commit_file" | "commit_files" | "apply_commit" | "change_ref" => "code:write",
            "list_items"
            | "get_item"
            | "list_metadata"
            | "list_comments"
            | "list_comment_page"
            | "timeline"
            | "list_reviews"
            | "list_review_page"
            | "list_review_history"
            | "list_checks"
            | "list_merge_queue"
            | "list_merge_versions"
            | "merge_status"
            | "list_relations" => "issues:read",
            "create_issue" | "update_item" | "comment" | "put_label" | "put_milestone"
            | "set_assignees" | "set_relation" => "issues:write",
            "review"
            | "create_merge_request"
            | "merge_preview"
            | "merge"
            | "merge_with"
            | "retry_merge"
            | "cancel_merge" => "reviews:write",
            "report_check" => "checks:write",
            "get_release"
            | "list_releases"
            | "list_assets"
            | "generate_release_notes"
            | "get_release_provenance" => "releases:read",
            "create_release" | "update_release" | "delete_release" | "delete_asset" => {
                "releases:write"
            }
            "list_events" => "events:read",
            "get_platform_task" | "list_platform_tasks" => "tasks:read",
            "submit_platform_task" | "cancel_platform_task" | "retry_platform_task" => {
                "tasks:write"
            }
            _ => return Err(denied()),
        };
        self.require(permission)
    }
    pub(crate) fn access_log(&self, action: &str, repo: &str) -> R<()> {
        self.db.execute(
            "INSERT INTO audit_log VALUES(?,?,?,?,?)",
            params![id(), self.user, action, repo, now()],
        )?;
        Ok(())
    }
}

pub(crate) fn list_access_log(c: &Ctx, p: Page) -> R<Events> {
    ensure!(c.admin, denied());
    let events = list(
        c.db,
        "SELECT actor,action,repo,created FROM audit_log ORDER BY created DESC,id LIMIT ? OFFSET ?",
        params![limit(p.limit), p.after.max(0)],
        |row| {
            // 格式 14 的审计日志没有 detail 列。导入任务 ID 不含斜杠，读出时保持动作名稳定。
            let stored: String = row.get(1)?;
            let (action, detail) = stored
                .split_once('/')
                .filter(|(name, _)| name.starts_with("import."))
                .unwrap_or((&stored, ""));
            Ok(Event {
                actor: row.get(0)?,
                action: action.to_owned(),
                detail: detail.to_owned(),
                repo: row.get(2)?,
                created: row.get(3)?,
                ..Default::default()
            })
        },
    )?;
    Ok(Events {
        events,
        epoch: setting(c.db, "epoch")?,
    })
}
