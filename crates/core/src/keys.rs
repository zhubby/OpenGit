// [INPUT]: 未限定范围的用户令牌和 OpenSSH 公钥
// [OUTPUT]: 公钥登记、列举与撤销
// [POS]: 用户只能修改自己的密钥，指纹在实例内唯一
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use ssh_key::{Algorithm, HashAlg, PublicKey};

pub fn add_ssh_key(c: &Ctx, x: NewSshKey) -> R<SshKey> {
    c.unrestricted()?;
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
    let entry = SshKey {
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
    c.event("", "ssh_key.added", &entry.id, 0)?;
    Ok(entry)
}
pub fn list_ssh_keys(c: &Ctx, _: Empty) -> R<SshKeys> {
    c.unrestricted()?;
    Ok(SshKeys {
        keys: list(
            c.db,
            "SELECT id,title,public_key,fingerprint,created FROM ssh_keys WHERE login=? ORDER BY created,id",
            [&c.user],
            |row| {
                Ok(SshKey {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    public_key: row.get(2)?,
                    fingerprint: row.get(3)?,
                    created: row.get(4)?,
                })
            },
        )?,
    })
}
pub fn delete_ssh_key(c: &Ctx, x: Key) -> R<Empty> {
    c.unrestricted()?;
    crate::git::check_revocation(c, &c.user)?;
    ensure!(
        c.db.execute(
            "DELETE FROM ssh_keys WHERE id=? AND login=?",
            params![x.id, c.user]
        )? == 1,
        absent()
    );
    c.event("", "ssh_key.deleted", &x.id, 0)?;
    Ok(Empty {})
}
