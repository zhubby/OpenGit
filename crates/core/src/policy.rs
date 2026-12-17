// [INPUT]: 授权上下文、完整 Git 引用和待合并提交
// [OUTPUT]: 生效策略查询、多条引用规则与 CODEOWNERS 审批汇总和可重放的 CI 合并预览
// [POS]: Git 推送、API 编辑和 MR 共用策略，签名与代码所有者独立校验
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    git::{self, Change, ZERO},
    issues, merge, signatures,
    store::{
        Commit, Ctx, Eligibility, Item, ItemKey, R, RefPolicy, RefRule, RefRules, RefTarget, Repo,
        Repository, bad, blocked, denied, encode, ensure, jsons, name, now, params,
    },
};
use git2::{Oid, Repository as Bare};
use std::collections::HashSet;

pub(crate) fn set_ref_rule(c: &Ctx, mut x: RefRule) -> R<RefRule> {
    let repo = c.repo(&x.repo, 5)?;
    c.writable(&repo.id)?;
    x.repo = repo.id;
    let tag = x.pattern.starts_with("refs/tags/");
    ensure!(
        (tag || x.pattern.starts_with("refs/heads/"))
            && x.pattern.len() < 512
            && !x.pattern.contains('\0')
            && git2::Reference::is_valid_name(&x.pattern.replace('*', "x")),
        bad("invalid ref pattern")
    );
    if x.remove {
        c.db.execute(
            "DELETE FROM ref_rules WHERE repo=? AND pattern=?",
            params![x.repo, x.pattern],
        )?;
    } else {
        ensure!((0..=100).contains(&x.approvals), bad("invalid approvals"));
        if x.approvals > 0
            || !x.checks.is_empty()
            || !x.merge_checks.is_empty()
            || x.resolve_threads
            || x.codeowners
            || x.up_to_date
        {
            x.require_mr = true;
        }
        ensure!(
            !tag || (!x.require_mr && x.merge_allow.is_empty()),
            bad("MR rules require a branch")
        );
        ensure!(
            x.push_allow.len() + x.merge_allow.len() <= 256
                && x.checks.len() + x.merge_checks.len() <= 64,
            bad("rule too large")
        );
        for user in x.push_allow.iter_mut().chain(&mut x.merge_allow) {
            *user = if let Some(team) = user.strip_prefix("team/") {
                format!("team/{}", name(team)?)
            } else {
                name(user)?
            };
        }
        for check in x.checks.iter_mut().chain(&mut x.merge_checks) {
            let (issuer, key) = check.split_once('/').ok_or_else(|| bad("issuer/name"))?;
            c.db.query_row(
                "SELECT 1 FROM tokens WHERE service AND id=? AND repo=? AND expires>?",
                params![issuer, x.repo, now()],
                |_| Ok(()),
            )?;
            *check = format!("{issuer}/{}", name(key)?);
        }
        c.db.execute("INSERT INTO ref_rules VALUES(?,?,?) ON CONFLICT(repo,pattern) DO UPDATE SET body=excluded.body",params![x.repo,x.pattern,encode(&x)?])?;
    }
    c.event(&x.repo, "ref_rule.changed", &encode(&x)?, 0)?;
    Ok(x)
}

pub(crate) fn list_ref_rules(c: &Ctx, x: Repo) -> R<RefRules> {
    let r = c.repo(&x.repo, 1)?;
    Ok(RefRules { rules: all(c, &r)? })
}

fn all(c: &Ctx, r: &Repository) -> R<Vec<RefRule>> {
    jsons(
        c.db,
        "SELECT body FROM ref_rules WHERE repo=? ORDER BY pattern",
        [&r.id],
    )
}
fn rules(c: &Ctx, r: &Repository, key: &str) -> R<Vec<RefRule>> {
    Ok(all(c, r)?
        .into_iter()
        .filter(|rule| matches_pattern(&rule.pattern, key))
        .collect())
}

// 星号匹配零个或多个字节，允许跨子目录。每次失败只回退到最近的星号。
pub(crate) fn matches_pattern(pattern: &str, path: &str) -> bool {
    let pat = pattern.as_bytes();
    let text = path.as_bytes();
    let (mut p, mut i, mut start, mut star) = (0, 0, 0, None);
    while i < text.len() {
        if pat.get(p) == Some(&b'*') {
            p += 1;
            star = Some(p);
            start = i;
        } else if pat.get(p) == Some(&text[i]) {
            p += 1;
            i += 1;
        } else if let Some(next) = star {
            start += 1;
            i = start;
            p = next;
        } else {
            return false;
        }
    }
    pat[p..].iter().all(|b| *b == b'*')
}

pub(crate) fn includes(c: &Ctx, r: &Repository, allowed: &[String], user: &str) -> R<bool> {
    for account in allowed {
        if account == user {
            return Ok(true);
        }
        if let Some(team) = account.strip_prefix("team/")
            && crate::teams::includes(c, &r.owner, user, team)?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(crate) fn get_ref_policy(c: &Ctx, x: RefTarget) -> R<RefPolicy> {
    git::reference(&x.name)?;
    let tag = x.name.strip_prefix("refs/tags/");
    ensure!(
        tag.is_some() || x.name.starts_with("refs/heads/"),
        bad("branch or tag required")
    );
    let r = c.repo(&x.repo, 1)?;
    let default_branch = x.name.strip_prefix("refs/heads/") == Some(r.branch.as_str());
    let published_tag = match tag {
        Some(name) => git::published_tag(c, &r, name)?,
        None => false,
    };
    let protected = tag.is_some() && r.rules.as_ref().is_some_and(|rules| rules.protect_tags);
    let mut policy = RefPolicy {
        default_branch,
        published_tag,
        deny_delete: default_branch || published_tag,
        deny_force: default_branch || published_tag,
        matching: rules(c, &r, &x.name)?,
        push_access: !r.archived && r.role >= if protected { 4 } else { 3 },
        merge_access: !r.archived && r.role >= 4 && tag.is_none(),
        name: x.name,
        ..Default::default()
    };
    if let Some(rules) = r.rules.as_ref().filter(|_| default_branch) {
        policy.require_mr = rules.require_mr;
        policy.approvals = rules.approvals;
        policy.checks.clone_from(&rules.checks);
        policy.resolve_threads = rules.resolve_threads;
    }
    for rule in &policy.matching {
        policy.require_mr |= rule.require_mr;
        policy.deny_delete |= rule.deny_delete || rule.require_mr;
        policy.deny_force |= rule.deny_force || rule.require_mr;
        policy.signed |= rule.signed;
        policy.codeowners |= rule.codeowners;
        policy.resolve_threads |= rule.resolve_threads;
        policy.up_to_date |= rule.up_to_date;
        policy.approvals = policy.approvals.max(rule.approvals);
        policy.checks.extend_from_slice(&rule.checks);
        policy.merge_checks.extend_from_slice(&rule.merge_checks);
        policy.push_access &=
            rule.push_allow.is_empty() || includes(c, &r, &rule.push_allow, &c.user)?;
        policy.merge_access &=
            rule.merge_allow.is_empty() || includes(c, &r, &rule.merge_allow, &c.user)?;
    }
    for checks in [&mut policy.checks, &mut policy.merge_checks] {
        checks.sort_unstable();
        checks.dedup();
    }
    Ok(policy)
}

fn authorize_push(c: &Ctx, r: &Repository, rule: &RefRule, old: &str) -> R<()> {
    ensure!(
        rule.push_allow.is_empty() || includes(c, r, &rule.push_allow, &c.user)?,
        denied()
    );
    ensure!(
        old == ZERO || !rule.require_mr,
        blocked("merge request required")
    );
    Ok(())
}

// 文件编辑和摘取提交会在本地创建对象，先拒绝没有权限或无法签名的请求。
pub(crate) fn allow_edit(c: &Ctx, r: &Repository, key: &str, old: &str) -> R<()> {
    git::allow_direct_update(r, key, old)?;
    for rule in rules(c, r, key)? {
        authorize_push(c, r, &rule, old)?;
        ensure!(!rule.signed, blocked("signed commits required"));
    }
    Ok(())
}

pub(crate) fn direct(c: &Ctx, r: &Repository, v: &Change, objects: &Bare) -> R<()> {
    let tag = v.key.strip_prefix("refs/tags/");
    for rule in rules(c, r, &v.key)? {
        authorize_push(c, r, &rule, &v.old)?;
        if v.new == ZERO {
            ensure!(
                !rule.deny_delete && !rule.require_mr,
                blocked("protected ref deletion")
            );
            continue;
        }
        if v.old != ZERO && rule.deny_force {
            ensure!(
                tag.is_none() && objects.graph_descendant_of(v.new.parse()?, v.old.parse()?)?,
                blocked("protected non fast-forward")
            );
        }
        if rule.signed {
            if let Some(name) = tag {
                ensure!(
                    signatures::tag(c, r, objects, v.new.parse()?, name)?.verified,
                    blocked("signed tag required")
                );
            } else {
                ensure!(
                    signatures::range(c, r, objects, &v.old, &v.new)?,
                    blocked("signed commits required")
                );
            }
        }
    }
    Ok(())
}

fn preview_ref(number: i64) -> String {
    format!("refs/opengit/mr/{number}/preview")
}
pub(crate) fn merge_preview(c: &Ctx, x: ItemKey) -> R<Commit> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(!r.archived && (r.role >= 3 || c.service), denied());
    c.writable(&r.id)?;
    let i = issues::load(c, &r.id, x.number)?;
    ensure!(i.state == "open" && !i.draft, blocked("not ready"));
    let (head, base) = merge::heads(c, &r, &i)?;
    let dir = git::path(c, &r);
    let bare = Bare::open_bare(&dir)?;
    if let Some(oid) = current(&bare, &i, &head, &base)? {
        return Ok(Commit { oid });
    }
    let oid = opengit_git::merge(&dir, &base, &head, Some((&i.title, false)))
        .map_err(|_| blocked("merge conflict"))?;
    bare.reference(&preview_ref(i.number), oid.parse()?, true, "CI preview")?;
    c.event(&r.id, "mr.preview", &oid, i.number)?;
    Ok(Commit { oid })
}
fn current(repo: &Bare, i: &Item, head: &str, base: &str) -> R<Option<String>> {
    let oid = opengit_git::current(repo, &preview_ref(i.number))?;
    if oid.is_zero() {
        return Ok(None);
    }
    let commit = repo.find_commit(oid)?;
    Ok((commit.parent_count() == 2
        && commit.parent_id(0)? == Oid::from_str(base)?
        && commit.parent_id(1)? == Oid::from_str(head)?
        && commit.message_bytes() == i.title.as_bytes())
    .then(|| oid.to_string()))
}

pub(crate) fn restrict(
    c: &Ctx,
    r: &Repository,
    i: &Item,
    approved: &HashSet<String>,
    out: &mut Eligibility,
) -> R<()> {
    let matching = rules(c, r, &format!("refs/heads/{}", i.base))?;
    if matching.is_empty() {
        return Ok(());
    }
    let bare = Bare::open_bare(git::path(c, r))?;
    if matching.iter().any(|rule| rule.codeowners) {
        crate::owners::assess(c, r, &bare, out, approved)?;
        if out.invalid_codeowners || out.owner_rules != out.approved_owner_rules {
            out.reasons.push("code owner approval required".into());
        }
    }
    for rule in matching {
        if !rule.merge_allow.is_empty() && !includes(c, r, &rule.merge_allow, &c.user)? {
            out.reasons.push("merge not permitted".into());
        }
        if rule.up_to_date && !bare.graph_descendant_of(out.head.parse()?, out.base.parse()?)? {
            out.reasons.push("branch behind base".into());
        }
        if rule.signed && !signatures::range(c, r, &bare, &out.base, &out.head)? {
            out.reasons.push("signed commits required".into());
        }
        if out.approvals < rule.approvals {
            out.reasons.push("approval required".into());
        }
        if rule.resolve_threads
            && issues::list_comments(
                c,
                ItemKey {
                    repo: r.id.clone(),
                    number: i.number,
                },
            )?
            .comments
            .iter()
            .any(|v| !v.path.is_empty() && !v.resolved && !v.outdated)
        {
            out.reasons.push("unresolved threads".into());
        }
        check_status(c, r, &rule.checks, &out.head, &mut out.reasons)?;
        if !rule.merge_checks.is_empty() {
            if let Some(oid) = current(&bare, i, &out.head, &out.base)? {
                check_status(c, r, &rule.merge_checks, &oid, &mut out.reasons)?;
            } else {
                out.reasons.push("merge preview required".into());
            }
        }
    }
    Ok(())
}

pub(crate) fn check_status(
    c: &Ctx,
    r: &Repository,
    checks: &[String],
    oid: &str,
    reasons: &mut Vec<String>,
) -> R<()> {
    use crate::store::OptionalExtension;
    for required in checks {
        let (issuer, check) = required
            .split_once('/')
            .ok_or_else(|| blocked("invalid check"))?;
        let login: Option<String> =
            c.db.query_row(
                c.db.dialect(
                    "SELECT t.login FROM checks k JOIN tokens t ON k.issuer=t.id AND k.repo=t.repo
                WHERE k.repo=? AND k.oid=? AND k.issuer=? AND k.name=? AND t.service
                AND t.expires>? AND k.body ->> 'status'='success'",
                    "SELECT t.login FROM checks k JOIN tokens t ON k.issuer=t.id AND k.repo=t.repo
                WHERE k.repo=? AND k.oid=? AND k.issuer=? AND k.name=? AND t.service
                AND t.expires>? AND k.body::jsonb ->> 'status'='success'",
                ),
                params![r.id, oid, issuer, name(check)?, now()],
                |row| row.get(0),
            )
            .optional()?;
        if login
            .as_deref()
            .map(|user| merge::role(c, r, user))
            .transpose()?
            .unwrap_or(0)
            == 0
        {
            reasons.push(format!("check {required}"));
        }
    }
    Ok(())
}
pub(crate) fn checked_commit(
    c: &Ctx,
    r: &Repository,
    i: &Item,
    head: &str,
    base: &str,
) -> R<Option<String>> {
    if rules(c, r, &format!("refs/heads/{}", i.base))?
        .iter()
        .any(|q| !q.merge_checks.is_empty())
    {
        let bare = Bare::open_bare(git::path(c, r))?;
        let oid =
            current(&bare, i, head, base)?.ok_or_else(|| blocked("merge preview required"))?;
        Ok(Some(oid))
    } else {
        Ok(None)
    }
}
