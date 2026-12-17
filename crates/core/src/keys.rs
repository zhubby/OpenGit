// [INPUT]: 个人令牌、仓库授权和 OpenSSH 公钥
// [OUTPUT]: 个人与部署公钥的登记、过期、原子轮换、列举和撤销
// [POS]: 账号持有个人密钥，仓库管理员限定部署密钥的范围
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::{
    Ctx, DeployKey, DeployKeys, Empty, Key, NewSshKey, R, Repo, SshKey, SshKeys, absent, bad,
    denied, ensure, id, list, now, params,
};
use ssh_key::{Algorithm, HashAlg, PublicKey};

pub(crate) fn revoke_deploy_keys(c: &Ctx, repo: &str) -> R<()> {
    c.db.execute(
        "DELETE FROM ssh_keys WHERE id IN (SELECT id FROM ssh_policy WHERE repo=?)",
        [&repo],
    )?;
    Ok(())
}

fn register(c: &Ctx, x: DeployKey) -> R<DeployKey> {
    ensure!(
        x.expires == 0 || x.expires > now(),
        bad("expiry in the past")
    );
    let title = x.title.trim();
    ensure!(
        (1..=128).contains(&title.len()) && x.public_key.len() <= 4096,
        bad("invalid SSH key or title")
    );
    let key =
        PublicKey::from_openssh(x.public_key.trim()).map_err(|_| bad("invalid OpenSSH key"))?;
    ensure!(
        key.algorithm() == Algorithm::Ed25519,
        bad("expected ssh-ed25519")
    );
    let entry = DeployKey {
        repo: x.repo,
        writable: x.writable,
        expires: x.expires,
        last_used: 0,
        id: id(),
        title: title.into(),
        public_key: key.to_openssh()?,
        fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
        created: now(),
    };
    c.db.execute(
        "INSERT INTO ssh_keys VALUES(?,?,?,?,?,?)",
        params![
            entry.id,
            c.user,
            entry.fingerprint,
            entry.title,
            entry.public_key,
            entry.created
        ],
    )?;
    c.db.execute(
        "INSERT INTO ssh_policy VALUES(?,?,?,?,0)",
        params![
            entry.id,
            entry.repo,
            i64::from(entry.writable),
            entry.expires
        ],
    )?;
    c.event(&entry.repo, "ssh_key.added", &entry.id, 0)?;
    Ok(entry)
}
fn basic(key: DeployKey) -> SshKey {
    SshKey {
        id: key.id,
        title: key.title,
        public_key: key.public_key,
        fingerprint: key.fingerprint,
        created: key.created,
    }
}
pub(crate) fn add_ssh_key(c: &Ctx, x: NewSshKey) -> R<SshKey> {
    c.unrestricted()?;
    register(
        c,
        DeployKey {
            title: x.title,
            public_key: x.public_key,
            writable: true,
            ..Default::default()
        },
    )
    .map(basic)
}
pub(crate) fn add_deploy_key(c: &Ctx, mut x: DeployKey) -> R<DeployKey> {
    x.repo = c.repo(&x.repo, 5)?.id;
    register(c, x)
}
fn keys(c: &Ctx, repo: &str) -> R<DeployKeys> {
    let keys = list(
        c.db,
        "SELECT k.id,k.title,k.public_key,k.fingerprint,k.created,s.repo,s.writable,s.expires,s.last_used FROM ssh_keys k JOIN ssh_policy s ON k.id=s.id WHERE s.repo=?1 AND (?1<>'' OR k.login=?2) ORDER BY k.created,k.id",
        params![repo, c.user],
        |r| {
            Ok(DeployKey {
                id: r.get(0)?,
                title: r.get(1)?,
                public_key: r.get(2)?,
                fingerprint: r.get(3)?,
                created: r.get(4)?,
                repo: r.get(5)?,
                writable: r.get::<_, i64>(6)? == 1,
                expires: r.get(7)?,
                last_used: r.get(8)?,
            })
        },
    )?;
    Ok(DeployKeys { keys })
}
pub(crate) fn list_deploy_keys(c: &Ctx, x: Repo) -> R<DeployKeys> {
    keys(c, &c.repo(&x.repo, 5)?.id)
}
pub(crate) fn list_key_usage(c: &Ctx, _: Empty) -> R<DeployKeys> {
    c.unrestricted()?;
    keys(c, "")
}
pub(crate) fn set_ssh_key_expiry(c: &Ctx, x: DeployKey) -> R<DeployKey> {
    c.unrestricted()?;
    ensure!(x.expires >= 0, bad("negative expiry"));
    ensure!(c.db.execute("UPDATE ssh_policy SET expires=? WHERE id=? AND repo='' AND id IN (SELECT id FROM ssh_keys WHERE login=?)",params![x.expires,x.id,c.user])?==1,absent());
    c.event("", "ssh_key.expiry", &x.id, 0)?;
    keys(c, "")?
        .keys
        .into_iter()
        .find(|k| k.id == x.id)
        .ok_or_else(absent)
}
// 先登记替换密钥再撤销旧密钥。两步和审计共用一个事务，失败时旧密钥仍可用。
pub(crate) fn rotate_deploy_key(c: &Ctx, x: DeployKey) -> R<DeployKey> {
    let repo = c.repo(&x.repo, 5)?.id;
    let prior = keys(c, &repo)?
        .keys
        .into_iter()
        .find(|k| k.id == x.id)
        .ok_or_else(absent)?;
    // SSH 以登记人身份检查分支白名单，轮换不能改变执行身份。
    let owner: String = c.db.query_row(
        "SELECT login FROM ssh_keys WHERE id=?",
        [&prior.id],
        |row| row.get(0),
    )?;
    ensure!(owner == c.user, denied());
    let next = register(
        c,
        DeployKey {
            repo,
            title: prior.title.clone(),
            writable: prior.writable,
            expires: prior.expires,
            public_key: x.public_key,
            ..Default::default()
        },
    )?;
    delete_deploy_key(c, prior)?;
    Ok(next)
}
pub(crate) fn delete_deploy_key(c: &Ctx, x: DeployKey) -> R<Empty> {
    let repo = c.repo(&x.repo, 5)?.id;
    ensure!(
        c.db.execute(
            "DELETE FROM ssh_keys WHERE id=? AND id IN (SELECT id FROM ssh_policy WHERE repo=?)",
            params![x.id, repo]
        )? == 1,
        absent()
    );
    c.event(&repo, "ssh_key.deleted", &x.id, 0)?;
    Ok(Empty {})
}
pub fn list_ssh_keys(c: &Ctx, _: Empty) -> R<SshKeys> {
    c.unrestricted()?;
    Ok(SshKeys {
        keys: keys(c, "")?.keys.into_iter().map(basic).collect(),
    })
}
pub fn delete_ssh_key(c: &Ctx, x: Key) -> R<Empty> {
    c.unrestricted()?;
    crate::git::check_revocation(c, &c.user)?;
    ensure!(
        c.db.execute(
            "DELETE FROM ssh_keys WHERE id=? AND login=? AND id IN (SELECT id FROM ssh_policy WHERE repo='')",
            params![x.id, c.user]
        )? == 1,
        absent()
    );
    c.event("", "ssh_key.deleted", &x.id, 0)?;
    Ok(Empty {})
}
