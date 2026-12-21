// [INPUT]: 提交或附注标签的原始对象、用户公钥和仓库权限
// [OUTPUT]: SSH 签名验证结果及受保护分支待引入提交的验证
// [POS]: 仅信任当前有效且具备写权限的个人密钥，限定 git 命名空间
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    git, merge,
    store::{CodeQuery, Ctx, OptionalExtension, R, Repository, SignatureInfo, ensure, now, params},
};
use git2::{ObjectType, Oid, Repository as Bare};
use ssh_key::{HashAlg, PublicKey, SshSig};

fn verified_key(bytes: &[u8], content: &[u8]) -> Option<String> {
    let sig = SshSig::from_pem(bytes).ok()?;
    let key = PublicKey::new(sig.public_key().clone(), "");
    key.verify("git", content, &sig).ok()?;
    Some(key.fingerprint(HashAlg::Sha256).to_string())
}

fn fingerprint(repo: &Bare, oid: Oid, kind: ObjectType) -> R<Option<String>> {
    let odb = repo.odb()?;
    let (size, actual) = odb.read_header(oid)?;
    if actual != kind || size > 16 * 1024 * 1024 {
        return Ok(None);
    }
    if kind == ObjectType::Tag {
        const BEGIN: &[u8] = b"-----BEGIN SSH SIGNATURE-----";
        let object = odb.read(oid)?;
        let data = object.data();
        let Some(start) = data.windows(BEGIN.len()).position(|chunk| chunk == BEGIN) else {
            return Ok(None);
        };
        if start == 0 || data[start - 1] != b'\n' {
            return Ok(None);
        }
        Ok(verified_key(&data[start..], &data[..start]))
    } else {
        match repo.extract_signature(&oid, None) {
            Ok((sig, content)) => Ok(verified_key(&sig, &content)),
            Err(error) if error.code() == git2::ErrorCode::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }
}

fn check(c: &Ctx, r: &Repository, objects: &Bare, oid: Oid, kind: ObjectType) -> R<SignatureInfo> {
    let mut info = SignatureInfo {
        oid: oid.to_string(),
        ..Default::default()
    };
    if let Some(fp) = fingerprint(objects, oid, kind)? {
        info.fingerprint = fp;
        let login: Option<String> =
            c.db.query_row(
                "SELECT k.login FROM ssh_keys k JOIN ssh_policy s ON k.id=s.id
             WHERE k.fingerprint=? AND s.repo='' AND (s.expires=0 OR s.expires>?)",
                params![info.fingerprint, now()],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(user) = login
            && merge::role(c, r, &user)? >= 3
        {
            info.signer = user;
            info.verified = true;
        }
    }
    Ok(info)
}

pub(crate) fn tag(
    c: &Ctx,
    r: &Repository,
    objects: &Bare,
    oid: Oid,
    name: &str,
) -> R<SignatureInfo> {
    let mut info = check(c, r, objects, oid, ObjectType::Tag)?;
    // 签名覆盖附注标签中的原始名称。禁止将同一对象作为其他版本发布。
    if info.verified && objects.find_tag(oid)?.name_bytes() != name.as_bytes() {
        info.verified = false;
        info.signer.clear();
    }
    Ok(info)
}

pub(crate) fn verify_signature(c: &Ctx, x: CodeQuery) -> R<SignatureInfo> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(
        !crate::path_rules::has_rules(c, &r, "read")?,
        crate::store::blocked("signature verification is unavailable while path rules are active")
    );
    let dir = git::path(c, &r);
    let bare = Bare::open_bare(&dir)?;
    if let Some(name) = x.revision.strip_prefix("refs/tags/") {
        return tag(c, &r, &bare, git::exact(&dir, &x.revision)?.parse()?, name);
    }
    let oid = git::resolve(&dir, &x.revision)?;
    check(c, &r, &bare, oid.parse()?, ObjectType::Commit)
}

pub(crate) fn range(c: &Ctx, r: &Repository, repo: &Bare, old: &str, new: &str) -> R<bool> {
    let mut walk = repo.revwalk()?;
    let tip = new.parse()?;
    walk.push(tip)?;
    if old != git::ZERO {
        walk.hide(old.parse()?)?;
    } else {
        // 新分支只校验与默认分支相比新增的提交。隔离对象库不含引用。
        let base = git::current_oid(&git::path(c, r), &format!("refs/heads/{}", r.branch))?;
        if base != git::ZERO {
            walk.hide(base.parse()?)?;
        }
    }
    let mut changed = false;
    for oid in walk {
        changed = true;
        if !check(c, r, repo, oid?, ObjectType::Commit)?.verified {
            return Ok(false);
        }
    }
    // 回退到旧提交或新建同名快照时仍需验证目标。
    Ok(changed || check(c, r, repo, tip, ObjectType::Commit)?.verified)
}
