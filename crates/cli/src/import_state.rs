// [INPUT]: og 登录身份、来源、目标、导入快照和可选的独占状态文件
// [OUTPUT]: 不建仓的预检结果、带幂等键的建仓和完整引用校验后的仓库
// [POS]: 增强导入路径。源与令牌均不写入状态，续传先检查已记录的不可变目标 ID
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{
    import_git::{self, Snapshot},
    mirror::{self, Import},
    *,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

#[derive(Serialize, Deserialize)]
struct Record {
    format: u8,
    binding: String,
    snapshot: Snapshot,
    key: String,
    pending_actor: Option<String>,
    target: Option<(String, i64)>,
    complete: bool,
}

fn load(path: &Path) -> Result<(File, Option<Record>)> {
    let mut lock = path.as_os_str().to_owned();
    lock.push(".lock");
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(lock)?;
    file.try_lock().context("导入任务正在运行")?;
    let existing = if path.try_exists()? {
        ensure!(!path.is_symlink(), "导入状态不能使用符号链接");
        Some(serde_json::from_reader(File::open(path)?)?)
    } else {
        None
    };
    Ok((file, existing))
}

fn save(path: &Path, record: &Record) -> Result<()> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, record)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    File::open(dir)?.sync_all()?;
    Ok(())
}

fn adapter(cx: &Client, dir: &Path) -> Result<tokio::process::Command> {
    let mut cmd = repo::adapter(cx)?;
    mirror::sandbox(mirror::prepare(&mut cmd), dir);
    Ok(cmd.into())
}

fn check_repo(r: &Repository, path: &str, version: i64, branch: &str) -> Result<()> {
    ensure!(
        !r.archived
            && !r.internal
            && r.transfer_to.is_empty()
            && r.deleted == 0
            && r.branch == branch
            && r.version == version
            && format!("{}/{}", r.owner, r.name) == path,
        "目标仓库已变化，请核对权限、名称、版本与默认分支"
    );
    Ok(())
}

fn target_url(cx: &Client, id: &str) -> String {
    format!("opengit://{}/{id}", cx.session.server.host)
}

async fn verify(
    cx: &mut Client,
    dir: &Path,
    record: &Record,
    path: &str,
) -> Result<Option<Repository>> {
    let Some((id, version)) = &record.target else {
        return Ok(None);
    };
    let target = cx.repository(id.clone()).await?;
    check_repo(&target, path, *version, &record.snapshot.branch)?;
    let done = import_git::matches(
        dir,
        &mut adapter(cx, dir)?,
        &target_url(cx, id),
        &record.snapshot,
    )
    .await?;
    ensure!(
        done || !record.complete,
        "已完成的目标仓库变为空仓，禁止重推"
    );
    Ok(done.then_some(target))
}

fn report(cx: &Client, r: &Repository, file: &Path, record: &mut Record) -> Result<()> {
    if !record.complete {
        record.complete = true;
        save(file, record)?;
    }
    cx.show(r, format!("已核验导入 {}/{}", r.owner, r.name))
}

pub(super) async fn run(cx: &mut Client, entry: Import) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let dir = dir.path();
    let login = rpc!(cx, profile, User::default()).login;
    let (owner, name) = entry.name.split_once('/').unwrap_or((&login, &entry.name));
    let path = format!("{owner}/{name}").to_ascii_lowercase();
    let binding = hex::encode(Sha256::digest(serde_json::to_vec(&(
        &cx.session.server.host,
        &login,
        &entry.source,
        &path,
        &entry.branch,
        entry.resume,
    ))?));
    let file = entry.state.as_deref();
    let mut loaded = file.map(load).transpose()?;
    let mut prior = loaded.as_mut().and_then(|(_, p)| p.take());
    let actor = |key: &str, token: &str| hex::encode(Sha256::digest(format!("{key}:{token}")));
    if let Some(record) = prior.as_mut() {
        ensure!(
            record.format == 1
                && record.binding == binding
                && record.snapshot.digest == import_git::digest(&record.snapshot.refs),
            "状态文件绑定的来源、目标或分支不匹配"
        );
        if entry.dry_run {
            ensure!(
                record.pending_actor.is_none() && record.target.is_none(),
                "导入任务已建仓或正在核对建仓结果，请直接续传"
            );
        } else if let Some(expected) = &record.pending_actor {
            ensure!(
                *expected == actor(&record.key, &cx.session.token),
                "建仓响应未确认，请用原 OpenGit 令牌核对结果"
            );
        } else if let Some(repo) = verify(cx, dir, record, &path).await? {
            return report(cx, &repo, file.context("缺少导入状态文件")?, record);
        }
    }
    let snapshot = import_git::capture(dir, &entry.source, entry.branch.as_deref(), || {
        let mut cmd = mirror::external(&entry.source)?;
        mirror::sandbox(mirror::prepare(&mut cmd), dir);
        Ok(cmd.into())
    })
    .await?;
    if entry.dry_run {
        if entry.resume {
            mirror::resume_target(cx, &path, &snapshot.branch, dir).await?;
        }
        let record = Record {
            format: 1,
            binding,
            snapshot,
            key: uuid::Uuid::new_v4().to_string(),
            pending_actor: None,
            target: None,
            complete: false,
        };
        if let Some(file) = file {
            save(file, &record)?;
        }
        let snapshot = &record.snapshot;
        return cx.show(
            &json!({"dry_run":true,"target":path,"snapshot":snapshot,"git_only":true}),
            format!(
                "{path} · {} · {} 条引用 · {} 个对象 · {} 字节 · {} 个 LFS 指针（仅迁移 Git） · {}",
                snapshot.branch,
                snapshot.refs.len(),
                snapshot.objects,
                snapshot.bytes,
                snapshot.lfs.len(),
                snapshot.digest
            ),
        );
    }
    let file = file.context("缺少导入状态文件")?;
    let mut record = if let Some(r) = prior {
        ensure!(
            snapshot == r.snapshot,
            "来源已变化，请先重新预检，禁止自动替换已确认的导入快照"
        );
        r
    } else {
        Record {
            format: 1,
            binding,
            snapshot,
            key: uuid::Uuid::new_v4().to_string(),
            pending_actor: None,
            target: None,
            complete: false,
        }
    };
    if record.target.is_none() {
        let target = if entry.resume {
            mirror::resume_target(cx, &path, &record.snapshot.branch, dir).await?
        } else {
            record.pending_actor = Some(actor(&record.key, &cx.session.token));
            save(file, &record)?;
            let mut req = cx.request(NewRepo {
                owner: owner.to_string(),
                name: name.to_string(),
                branch: record.snapshot.branch.clone(),
                ..Default::default()
            })?;
            req.metadata_mut()
                .insert("idempotency-key", record.key.parse()?);
            cx.api.create_repository(req).await?.into_inner()
        };
        record.target = Some((target.id, target.version));
        record.pending_actor = None;
        save(file, &record)?;
    }
    if let Some(repo) = verify(cx, dir, &record, &path).await? {
        return report(cx, &repo, file, &mut record);
    }
    let (id, version) = record.target.as_ref().context("缺少导入目标")?;
    let result = import_git::push(dir, &mut adapter(cx, dir)?, &target_url(cx, id), *version).await;
    if let Some(repo) = verify(cx, dir, &record, &path).await? {
        return report(cx, &repo, file, &mut record);
    }
    result?;
    bail!("无法核对目标引用，请保留状态文件并重试")
}
