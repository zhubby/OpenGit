// [INPUT]: 议题指派候选、评论和评审分页、凭证的显式授权、请求来源和主机可用空间
// [OUTPUT]: 协作、评审历史、队列查询与重试、受限令牌自查、站点凭据期限和映射、provider-neutral SCM 能力和逐操作授权、独立密码限流、动态通用限频与磁盘预留、写入保护、导入任务审计与管理统计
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

pub(crate) fn default_reserve() -> R<u64> {
    crate::config("MIN_FREE_BYTES")
        .map_or(Ok(64 * 1024 * 1024), |s| Ok(s.to_string_lossy().parse()?))
}

pub(crate) fn available(root: &Path) -> R<u64> {
    let fs = rustix::fs::statvfs(root)?;
    Ok(fs.f_bavail.saturating_mul(fs.f_frsize))
}

pub(crate) fn space(root: &Path, bytes: u64) -> R<()> {
    space_with_reserve(root, bytes, default_reserve()?)
}

pub(crate) fn space_with_reserve(root: &Path, bytes: u64, reserve: u64) -> R<()> {
    ensure!(
        available(root)?.saturating_sub(reserve) >= bytes.max(1),
        full()
    );
    Ok(())
}

#[derive(Default)]
pub(crate) struct Limits {
    requests: Mutex<HashMap<String, (Instant, u64)>>,
    pub calls: AtomicU64,
    pub micros: AtomicU64,
    pub incoming: AtomicU64,
    pub outgoing: AtomicU64,
}
impl Limits {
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

impl Ctx<'_> {
    pub(crate) fn check_write_space(&self, method: &str) -> R<()> {
        match method {
            // 这些入口在确认写入内容或登录身份后执行各自的空间检查。
            "profile"
            | "password_login"
            | "begin_password_login"
            | "complete_password_login"
            | "update_system_settings" => Ok(()),
            _ => self.check_space(0),
        }
    }

    pub(crate) fn check_login_space(&self, login: &str) -> R<()> {
        // 预留过高时仍允许管理员重新登录并恢复配置。保留密码、二次认证和限频检查。
        if let Err(error) = self.check_space(0) {
            let admin: bool = self.db.query_row(
                "SELECT admin FROM principals WHERE name=? AND NOT disabled",
                [&login],
                |row| row.get(0),
            )?;
            if !admin {
                return Err(error);
            }
            space_with_reserve(self.root, 0, 0)?;
        }
        Ok(())
    }

    pub(crate) fn check_space(&self, bytes: u64) -> R<()> {
        match self.app {
            Some(app) => app.check_space(self.root, bytes),
            None => space(self.root, bytes),
        }
    }
}

impl App {
    pub(crate) fn check_space(&self, root: &Path, bytes: u64) -> R<()> {
        space_with_reserve(
            root,
            bytes,
            self.stream_limits
                .settings()
                .min_free_bytes
                .unwrap_or_default(),
        )
    }

    pub(crate) fn count_request(&self, key: String) -> Result<(), Status> {
        let limit = self.stream_limits.settings().requests_per_minute;
        if limit == 0 {
            return Ok(());
        }
        self.limits.count_auth(key, limit.into())
    }
    pub fn allow_peer(&self, ip: IpAddr) -> bool {
        self.count_request(format!("ip:{ip}")).is_ok()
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
    "reviews:read",
    "reviews:write",
    "checks:write",
    "releases:read",
    "releases:write",
    "events:read",
    "tasks:read",
    "tasks:write",
    "repository:read",
    "repository:write",
    "members:read",
    "members:write",
    "policy:read",
    "policy:write",
    "webhooks:read",
    "webhooks:write",
    "git:read",
    "git:write",
    "archive:read",
    "lfs:read",
    "lfs:write",
    "search:read",
    "audit:read",
    "site:manage",
    "repository:create",
];
pub(crate) fn validate(scopes: &[String]) -> R<()> {
    ensure!(
        scopes.len() <= SCOPES.len() && scopes.iter().all(|s| SCOPES.contains(&s.as_str())),
        bad("unknown token scope")
    );
    Ok(())
}

impl Ctx<'_> {
    pub(crate) fn load_token_permissions(&mut self) -> R<()> {
        if let Some(list) = self
            .db
            .query_row(
                "SELECT scopes FROM token_scopes WHERE id=?",
                [&self.token],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            self.permissions = list.split(',').map(str::to_owned).collect();
            validate(&self.permissions)?;
        }
        self.verify_mapping()
    }
    pub(crate) fn require(&self, permission: &str) -> R<()> {
        ensure!(
            !crate::site_users::is_manager(self) || permission == "site:manage",
            denied()
        );
        ensure!(self.token.is_empty() || self.token_active(), unauth());
        if !self.permissions.is_empty() {
            ensure!(self.permissions.iter().any(|s| s == permission), denied());
        }
        Ok(())
    }
    pub(crate) fn require_any(&self, permissions: &[&str]) -> R<()> {
        ensure!(!crate::site_users::is_manager(self), denied());
        ensure!(self.token.is_empty() || self.token_active(), unauth());
        if !self.permissions.is_empty() {
            ensure!(
                permissions
                    .iter()
                    .any(|permission| self.permissions.iter().any(|s| s == *permission)),
                denied()
            );
        }
        Ok(())
    }
    pub(crate) fn authorize(&self, method: &str) -> R<()> {
        if !self.token.is_empty() && !self.token_active() {
            ensure!(method == "get_token_identity", unauth());
        }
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
        if crate::site_users::is_manager(self) {
            ensure!(
                matches!(
                    method,
                    "get_token_identity"
                        | "get_capabilities"
                        | "list_repositories"
                        | "get_repository"
                        | "get_site_integration"
                        | "resolve_site_user"
                        | "bind_site_user"
                        | "unbind_site_user"
                        | "list_site_user_mappings"
                        | "exchange_user_token"
                        | "sync_project_member"
                ),
                denied()
            );
        }
        if self.mapped() {
            crate::site_users::authorize_method(self, method)?;
        }
        let permission = match method {
            "get_site_integration"
            | "resolve_site_user"
            | "bind_site_user"
            | "unbind_site_user"
            | "list_site_user_mappings"
            | "exchange_user_token"
            | "sync_project_member" => "site:manage",
            "create_repository" if self.mapped() => "repository:create",
            "get_token_identity"
            | "get_two_factor_status"
            | "begin_two_factor_setup"
            | "confirm_two_factor_setup"
            | "disable_two_factor"
            | "get_repository"
            | "list_repositories"
            | "get_capabilities"
            | "get_operation_receipt" => return Ok(()),
            "create_repository"
            | "update_repository"
            | "transfer_repository"
            | "delete_repository"
            | "restore_repository"
            | "purge_repository"
            | "fork_repository"
            | "sync_fork" => "repository:write",
            "list_collaborators" | "list_members" => "members:read",
            "set_collaborator" | "set_member" | "set_team_member" => "members:write",
            "get_org_policy" => "policy:read",
            "set_team_parent" | "set_org_default" => "policy:write",
            "create_organization"
            | "update_organization"
            | "rename_organization"
            | "delete_organization"
            | "update_org_notification_settings" => "members:write",
            "list_organizations" | "get_org_notification_settings" => "members:read",
            "get_ref_policy" | "list_ref_rules" | "list_path_rules" => "policy:read",
            "set_ref_rule" | "set_path_rule" | "set_rules" => "policy:write",
            "list_webhooks" => "webhooks:read",
            "create_webhook" | "update_webhook" | "delete_webhook" => "webhooks:write",
            "list_deploy_keys" => "repository:read",
            "add_deploy_key" | "rotate_deploy_key" | "delete_deploy_key" => "repository:write",
            "cross_merge" | "refresh_cross_merge" => "reviews:write",
            "verify_repository" | "restore_ref" => "repository:write",
            "list_deleted_refs" => "repository:read",
            "git" => "git:read",
            "archive" => "archive:read",
            "download" => "releases:read",
            "download_lfs" => "lfs:read",
            "upload" => "releases:write",
            "list_access_log" | "audit" => "audit:read",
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
            "put_wiki_page" | "delete_wiki_page" | "restore_wiki_page" => "code:write",
            "get_wiki_page" | "list_wiki_pages" | "list_wiki_history" => "code:read",
            "read_code" | "get_repository_code_stats" | "verify_signature" => "code:read",
            "search_code" | "search_symbols" | "compare_versions" => {
                self.require_any(&["search:read", "code:read"])?;
                return Ok(());
            }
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
            | "timeline"
            | "list_checks"
            | "list_merge_queue"
            | "list_merge_versions"
            | "list_relations" => "issues:read",
            "list_comment_page"
            | "list_issue_attachments"
            | "download_issue_attachment"
            | "list_reviews"
            | "list_review_page"
            | "list_review_history"
            | "merge_status" => {
                self.require_any(&["reviews:read", "issues:read"])?;
                return Ok(());
            }
            "create_issue"
            | "bind_issue_attachments"
            | "upload_issue_attachment"
            | "update_item"
            | "comment"
            | "delete_comment"
            | "put_label"
            | "put_milestone"
            | "list_issue_assignees"
            | "set_assignees"
            | "set_relation" => "issues:write",
            "resolve_discussion" => "reviews:write",
            "review"
            | "unapprove"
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
            "list_events" | "get_event_stream_limits" => "events:read",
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

pub(crate) fn capabilities(c: &Ctx<'_>, repo_role: i64, instance_level: bool) -> Vec<String> {
    let authenticated = !c.user.is_empty();
    let allowed = |scope: &str| {
        authenticated && (c.permissions.is_empty() || c.permissions.iter().any(|s| s == scope))
    };
    let read = |scope: &str| !authenticated || allowed(scope);
    let review_read = read("reviews:read") || read("issues:read");
    let organization_capabilities =
        instance_level && authenticated && c.scope.is_empty() && !c.service;
    let repository_capabilities = !instance_level || !organization_capabilities;
    let mut out = Vec::new();
    if crate::site_users::is_manager(c) {
        out.push("repository.read".to_owned());
        if instance_level {
            out.push("site.manage".to_owned());
        }
        return out;
    }
    if instance_level && c.mapped() && c.scope.is_empty() && allowed("repository:create") {
        out.push("repository.create".to_owned());
    }
    if repo_role >= 1 && (read("repository:read") || read("code:read")) {
        out.push("repository.read".to_owned());
    }
    if repo_role >= 1 && read("code:read") {
        out.push("code.read".to_owned());
        out.push("branches.read".to_owned());
        out.push("tags.read".to_owned());
        out.push("commits.read".to_owned());
    }
    if repo_role >= 3 && (allowed("code:write") || allowed("git:write")) {
        out.extend(
            ["branches.write", "tags.write", "commits.write", "git.push"]
                .into_iter()
                .map(str::to_owned),
        );
    }
    if repo_role >= 4 && allowed("repository:write") {
        out.push("repository.write".to_owned());
    }
    if repo_role >= 1 && (read("archive:read") || read("code:read")) {
        out.push("archive.read".to_owned());
    }
    if repo_role >= 1 && (read("lfs:read") || read("code:read")) {
        out.push("lfs.read".to_owned());
    }
    if repo_role >= 3 && allowed("lfs:write") {
        out.push("lfs.write".to_owned());
    }
    if repo_role >= 1 && read("issues:read") {
        out.push("issues.read".to_owned());
    }
    if repo_role >= 1 && allowed("issues:write") {
        out.push("issues.write".to_owned());
    }
    if repo_role >= 1 && read("issues:read") {
        out.push("merge_requests.read".to_owned());
    }
    if repo_role >= 3 && allowed("reviews:write") {
        out.push("merge_requests.write".to_owned());
        out.push("reviews.write".to_owned());
    }
    if repo_role >= 1 && review_read {
        out.push("reviews.read".to_owned());
        out.push("merge_status.read".to_owned());
    }
    if repo_role >= 1 && read("releases:read") {
        out.push("releases.read".to_owned());
    }
    if repo_role >= 4 && allowed("releases:write") {
        out.push("releases.write".to_owned());
    }
    if repository_capabilities && repo_role >= 1 && authenticated && allowed("members:read") {
        out.push("members.read".to_owned());
    }
    if repository_capabilities && repo_role >= 5 && allowed("members:write") {
        out.push("members.write".to_owned());
    }
    if repository_capabilities && repo_role >= 1 && authenticated && allowed("policy:read") {
        out.push("policy.read".to_owned());
    }
    if repository_capabilities && repo_role >= 5 && allowed("policy:write") {
        out.push("policy.write".to_owned());
    }
    if organization_capabilities && repo_role >= 1 && allowed("members:read") {
        out.push("organization.members.read".to_owned());
    }
    if organization_capabilities && repo_role >= 5 && allowed("members:write") {
        out.push("organization.members.write".to_owned());
    }
    if organization_capabilities && repo_role >= 1 && allowed("policy:read") {
        out.push("organization.policy.read".to_owned());
    }
    if organization_capabilities && repo_role >= 5 && allowed("policy:write") {
        out.push("organization.policy.write".to_owned());
    }
    if !c.service && repo_role >= 5 && authenticated && allowed("webhooks:read") {
        out.push("webhooks.read".to_owned());
    }
    if !c.service && repo_role >= 5 && allowed("webhooks:write") {
        out.push("webhooks.write".to_owned());
    }
    if read("search:read") || read("code:read") {
        out.push("search.read".to_owned());
    }
    if read("git:read") || read("code:read") {
        out.push("git.fetch".to_owned());
    }
    if audit_admin(c).is_ok() && allowed("audit:read") {
        out.push("audit.read".to_owned());
    }
    if authenticated && allowed("events:read") {
        out.push("events.read".to_owned());
    }
    out
}

pub(crate) fn audit_admin(c: &Ctx<'_>) -> R<()> {
    let principal_admin: bool =
        c.db.query_row(
            "SELECT admin FROM principals WHERE name=? AND kind='user'",
            [&c.user],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(false);
    ensure!(
        principal_admin && c.cap >= 5 && c.scope.is_empty() && !c.service,
        denied()
    );
    c.require("audit:read")
}

pub(crate) fn list_access_log(c: &Ctx, p: Page) -> R<Events> {
    audit_admin(c)?;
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
