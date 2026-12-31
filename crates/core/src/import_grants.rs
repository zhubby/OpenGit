// [INPUT]: 完整个人会话、仓库版本、站点授权、组织默认角色、已确认的 Git 引用摘要与 LFS 清单
// [OUTPUT]: 只在当前进程有效的导入授权、撤销、提交前复核和任务审计
// [POS]: 外部凭证不进入核心。临时授权只在 Git 与 LFS 入口解析，不可用作管理 RPC 的令牌
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, identity, store::*};
use opengit_git_protocol::Update;
use std::{
    collections::HashMap,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

#[derive(Default)]
pub(crate) struct Registry(Mutex<HashMap<String, Arc<Permit>>>);

pub(crate) struct Permit {
    id: String,
    login: String,
    parent: String,
    token_id: String,
    expires: i64,
    spec: RepositoryImportRequest,
    objects: HashMap<String, i64>,
    revoked: AtomicBool,
    used: AtomicBool,
}

impl Registry {
    // 未命中时只按普通凭证进行数据库查询，撤销或重启后不存在可用的回退授权。
    pub fn resolve(&self, digest: &str) -> (String, Option<Arc<Permit>>) {
        match self.0.lock().unwrap().get(digest).cloned() {
            Some(permit) => (permit.parent.clone(), Some(permit)),
            None => (digest.to_owned(), None),
        }
    }

    pub fn ticket(&self, id: &str) -> Option<crate::Access> {
        self.0.lock().unwrap().iter().find_map(|(digest, entry)| {
            (entry.id == id && entry.expires > now()).then(|| crate::Access {
                digest: digest.clone(),
                login: Some(entry.login.clone()),
            })
        })
    }

    fn issue(&self, digest: String, entry: Permit) -> R<()> {
        let mut active = self.0.lock().map_err(|_| full())?;
        active.retain(|_, p| p.expires > now());
        // 同一任务重新签发时令旧执行者失效。不同用户或仓库的同名任务互不影响。
        let replaces = |p: &Permit| {
            p.login == entry.login
                && p.spec.repo == entry.spec.repo
                && p.spec.task == entry.spec.task
        };
        let mut count = 0;
        let mut total = entry.objects.len();
        let mut owned = 0;
        for permit in active.values().filter(|p| !replaces(p)) {
            count += 1;
            total += permit.objects.len();
            owned += usize::from(permit.login == entry.login);
        }
        ensure!(count < 256 && owned < 16 && total <= 250_000, full());
        active.retain(|_, p| {
            if replaces(p) {
                p.revoked.store(true, Ordering::Release);
                return false;
            }
            true
        });
        active.insert(digest, Arc::new(entry));
        Ok(())
    }
}

fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn target(c: &Ctx, r: &Repository, x: &RepositoryImportRequest, write: bool) -> R<()> {
    ensure!(r.id == x.repo, denied());
    ensure!(r.version == x.version && r.branch == x.branch, stale());
    if write {
        c.unrestricted()?;
        ensure!(
            !x.verify_only
                && !r.public
                && !r.archived
                && r.transfer_to.is_empty()
                && identity::owns(c, &r.owner)?,
            denied()
        );
        let role: i64 =
            c.db.query_row(
                "SELECT role FROM org_defaults WHERE org=?",
                [&r.owner],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let extra: bool = c.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM grants WHERE repo=?1 UNION ALL SELECT 1 FROM site_project_members WHERE repo=?1)",
            [&r.id],
            |row| row.get(0),
        )?;
        ensure!(x.org_role == role && !extra, stale());
        ensure!(
            opengit_git_storage::refs(&git2::Repository::open_bare(git::path(c, r))?, false)?
                .is_empty(),
            stale()
        );
    }
    Ok(())
}

pub(crate) fn authorize_repository_import(
    c: &Ctx,
    mut x: RepositoryImportRequest,
) -> R<Credential> {
    c.unrestricted()?;
    ensure!(
        !x.task.is_empty()
            && x.task.len() <= 128
            && x.task
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            && (0..=5).contains(&x.org_role)
            && x.ttl >= 0
            && (x.verify_only && x.refs_digest.is_empty() || digest(&x.refs_digest)),
        bad("invalid repository import")
    );
    let r = c.repo(&x.repo, if x.verify_only { 1 } else { 5 })?;
    if !x.verify_only {
        c.writable(&r.id)?;
    }
    target(c, &r, &x, !x.verify_only)?;
    let mut objects = HashMap::new();
    let mut bytes = 0_i64;
    for object in std::mem::take(&mut x.lfs) {
        ensure!(
            object.size >= 0
                && digest(&object.oid)
                && objects.insert(object.oid, object.size).is_none(),
            bad("invalid import LFS manifest")
        );
        bytes = bytes.checked_add(object.size).ok_or_else(full)?;
    }
    ensure!(bytes <= r.quota || x.verify_only, full());
    let (parent, deadline): (String, i64) = c.db.query_row(
        "SELECT digest,expires FROM tokens WHERE id=? AND login=?",
        params![c.token, c.user],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let ttl = if x.ttl == 0 { 900 } else { x.ttl.min(900) };
    let value = Credential {
        id: format!("import_{}", id()),
        token: format!("ogi_{}{}", id(), id()),
        expires: (now() + ttl).min(deadline),
        ..Default::default()
    };
    ensure!(value.expires > now(), unauth());
    c.access_log(&format!("import.authorized/{}", x.task), &r.id)?;
    c.app.ok_or_else(denied)?.imports.issue(
        hash(&value.token),
        Permit {
            id: value.id.clone(),
            login: c.user.clone(),
            parent,
            token_id: c.token.clone(),
            expires: value.expires,
            spec: x,
            objects,
            revoked: AtomicBool::new(false),
            used: AtomicBool::new(false),
        },
    )?;
    Ok(value)
}

pub(crate) fn revoke_repository_import(c: &Ctx, x: Key) -> R<Empty> {
    c.unrestricted()?;
    let permits = &c.app.ok_or_else(denied)?.imports;
    let mut active = permits.0.lock().map_err(|_| full())?;
    let key = active
        .iter()
        .find_map(|(key, p)| (p.id == x.id && p.login == c.user).then(|| key.clone()));
    if let Some(entry) = key.and_then(|k| active.remove(&k)) {
        entry.revoked.store(true, Ordering::Release);
        drop(active);
        c.access_log(
            &format!("import.revoked/{}", entry.spec.task),
            &entry.spec.repo,
        )?;
    }
    Ok(Empty {})
}

impl Permit {
    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn check(&self, c: &Ctx, r: &Repository, write: bool) -> R<()> {
        ensure!(
            self.login == c.user
                && self.token_id == c.token
                && self.expires > now()
                && !self.revoked.load(Ordering::Acquire),
            unauth()
        );
        ensure!(!write || !self.used.load(Ordering::Acquire), denied());
        target(c, r, &self.spec, write)
    }

    pub fn object(&self, oid: &str, size: Option<i64>) -> R<()> {
        ensure!(
            self.objects
                .get(oid)
                .is_some_and(|length| size.is_none_or(|n| n == *length)),
            denied()
        );
        Ok(())
    }

    pub fn publish(
        &self,
        c: &Ctx,
        r: &Repository,
        updates: &[Update],
        options: &[String],
    ) -> R<()> {
        self.check(c, r, true)?;
        ensure!(
            options == [format!("opengit.import-empty={}", r.version)]
                && updates
                    .iter()
                    .any(|u| u.key == format!("refs/heads/{}", r.branch))
                && updates.iter().all(|u| u.old.is_zero() && !u.new.is_zero()),
            denied()
        );
        let mut ordered: Vec<_> = updates.iter().collect();
        ordered.sort_unstable_by_key(|u| &u.key);
        let mut sha = Sha256::new();
        for u in ordered {
            sha.update(format!("{}\t{}\n", u.key, u.new));
        }
        ensure!(
            hex::encode(sha.finalize()) == self.spec.refs_digest,
            stale()
        );
        if !self.objects.is_empty() {
            let ids = self.objects.keys().collect::<Vec<_>>();
            let query = c.db.dialect(
                "SELECT oid,size FROM lfs_objects WHERE repo=? AND oid IN (SELECT value FROM json_each(?))",
                "SELECT oid,size FROM lfs_objects WHERE repo=? AND oid IN (SELECT jsonb_array_elements_text(?::jsonb))",
            );
            let found = list(c.db, query, params![r.id, encode(&ids)?], |row| {
                let oid: String = row.get(0)?;
                self.object(&oid, Some(row.get(1)?))
            })?;
            ensure!(
                found.len() == ids.len(),
                blocked("missing import LFS object")
            );
        }
        ensure!(self.expires > now(), unauth());
        c.access_log(&format!("import.published/{}", self.spec.task), &r.id)
    }

    pub fn consume(&self) {
        self.used.store(true, Ordering::Release);
    }
}
