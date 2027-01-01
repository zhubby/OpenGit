// [INPUT]: 事务内确定的附件位置、校验摘要与源卷凭据，或停服独占的实例
// [OUTPUT]: 事务外逐块校验、便携备份的本地副本与清单、按登记精确回收的远端对象
// [POS]: 在线巡检、备份与停服维护共用，不枚举桶、不从备份恢复远端配置
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{PREFIX, Storage, load};
use crate::store::*;
use std::{collections::BTreeMap, io::Write};
use tokio::io::AsyncReadExt;

type Manifest = BTreeMap<PathBuf, String>;

#[derive(PartialEq)]
struct Object {
    id: String,
    size: i64,
    sha256: String,
}

pub(crate) struct Batch {
    storage: Option<Storage>,
    objects: Vec<Object>,
}

fn objects(db: &Connection, repo: &str) -> R<Vec<Object>> {
    db.rows(
        "SELECT a.id,a.size,a.sha256 FROM issue_attachments a
        JOIN settings s ON s.key='s3-attachment/' || a.id AND s.value='stored'
        WHERE (?1='' OR a.repo=?1) ORDER BY a.id",
        [&repo],
        |r| {
            Ok(Object {
                id: r.get(0)?,
                size: r.get(1)?,
                sha256: r.get(2)?,
            })
        },
    )
}

pub(crate) fn batch(root: &Path, db: &Connection, repo: &str) -> R<Batch> {
    let objects = objects(db, repo)?;
    let storage = if objects.is_empty() {
        None
    } else {
        Some(load(db)?.storage(root)?)
    };
    Ok(Batch { storage, objects })
}

impl Batch {
    pub(crate) fn is_empty(&self) -> bool {
        self.objects.is_empty()
    }

    pub(crate) fn bytes(&self) -> R<u64> {
        self.objects.iter().try_fold(0u64, |sum, item| {
            Ok(sum.checked_add(item.size.try_into()?).ok_or_else(full)?)
        })
    }

    pub(crate) fn unchanged(&self, db: &Connection, repo: &str) -> R<()> {
        ensure!(self.objects == objects(db, repo)?, stale());
        Ok(())
    }

    // 仅在停服命令或 spawn_blocking 内调用。没有远端对象时不启动运行时。
    pub(crate) fn run(&self, dest: Option<(&Path, &mut Manifest)>) -> R<()> {
        if self.storage.is_none() {
            return Ok(());
        }
        runtime()?.block_on(self.read(dest))
    }

    pub(crate) async fn read(&self, mut dest: Option<(&Path, &mut Manifest)>) -> R<()> {
        let Some(client) = &self.storage else {
            return Ok(());
        };
        let mut buf = vec![0; 65536];
        for object in &self.objects {
            let size = u64::try_from(object.size)?;
            // get 先校验 ID，创建本地文件前必须通过校验。
            let mut reader = client.get(&object.id, size).await?;
            let path = Path::new("blobs").join(&object.id);
            let mut output = if let Some((dir, _)) = &dest {
                Some(fs::File::create_new(dir.join(&path))?)
            } else {
                None
            };
            let mut sha = Sha256::new();
            let mut total = 0;
            loop {
                let n = reader.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                total += n as u64;
                sha.update(&buf[..n]);
                if let Some(file) = &mut output {
                    file.write_all(&buf[..n])?;
                }
            }
            ensure!(
                total == size && hex::encode(sha.finalize()) == object.sha256,
                Status::data_loss("issue attachment damaged")
            );
            if let (Some(file), Some((_, manifest))) = (output, &mut dest) {
                file.sync_all()?;
                manifest.insert(path, object.sha256.clone());
            }
        }
        Ok(())
    }
}

fn runtime() -> R<tokio::runtime::Runtime> {
    Ok(tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?)
}

pub(crate) fn localize(db: &Connection) -> R<()> {
    db.execute(
        "DELETE FROM settings WHERE key='object-storage' OR key LIKE 's3-attachment/%'",
        [],
    )?;
    Ok(())
}

pub(crate) fn retire(db: &Connection, repo: &str) -> R<()> {
    db.execute(
        "UPDATE settings SET value='retired' WHERE value='stored' AND key IN
        (SELECT 's3-attachment/' || id FROM issue_attachments WHERE repo=?)",
        [&repo],
    )?;
    Ok(())
}

// 停服独占锁下，先校验全部在用附件（包括单仓恢复后同 ID 的本地文件），再调用此函数。
pub(crate) fn collect(root: &Path, db: &Connection) -> R<()> {
    let keys = db.rows(
        "SELECT s.key FROM settings s WHERE s.key LIKE 's3-attachment/%'
        AND (s.value='retired' OR (s.value IN ('pending','stored') AND NOT EXISTS
        (SELECT 1 FROM issue_attachments a WHERE a.id=substr(s.key,length('s3-attachment/')+1))))",
        [],
        |r| r.get::<_, String>(0),
    )?;
    if keys.is_empty() {
        return Ok(());
    }
    let client = load(db)?.storage(root)?;
    let rt = runtime()?;
    for key in keys {
        let id = key.strip_prefix(PREFIX).ok_or_else(stale)?;
        rt.block_on(client.delete(id))?;
        db.execute("DELETE FROM settings WHERE key=?", [&key])?;
    }
    Ok(())
}
