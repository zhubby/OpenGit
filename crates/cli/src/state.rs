// [INPUT]: 客户端服务地址、仓库 ID、任务目标和本地状态文件
// [OUTPUT]: 绑定目标的事件游标、最近尝试记录及镜像同步结果
// [POS]: 同一状态文件仅允许一个写者，先写临时文件再原子替换
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    fs::{File, OpenOptions},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::time::sleep;

#[derive(Serialize, Deserialize, Default)]
pub(super) struct Progress {
    binding: String,
    pub epoch: String,
    pub after: i64,
    history: VecDeque<Attempt>,
}

#[derive(Serialize, Deserialize)]
struct Attempt {
    time: u64,
    event: i64,
    attempt: u8,
    success: bool,
    detail: String,
}

pub(super) struct State {
    path: PathBuf,
    _lock: File,
    pub progress: Progress,
}

impl State {
    pub(super) fn open(path: PathBuf, binding: &[&str]) -> Result<Self> {
        let mut lock = path.as_os_str().to_owned();
        lock.push(".lock");
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(lock)?;
        lock.try_lock().context("此任务正在运行")?;
        let fingerprint = hex::encode(Sha256::digest(serde_json::to_vec(binding)?));
        let progress = if path.try_exists()? {
            let prior: Progress = serde_json::from_reader(File::open(&path)?)?;
            ensure!(
                prior.binding == fingerprint,
                "任务主机、仓库或目标已变化，请另选状态文件"
            );
            prior
        } else {
            Progress {
                binding: fingerprint,
                ..Default::default()
            }
        };
        let state = Self {
            path,
            _lock: lock,
            progress,
        };
        if !state.path.try_exists()? {
            state.persist()?;
        }
        Ok(state)
    }
    fn persist(&self) -> Result<()> {
        let parent = self
            .path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer(&mut file, &self.progress)?;
        file.as_file().sync_all()?;
        file.persist(&self.path)?;
        Ok(())
    }
    pub(super) fn record(
        &mut self,
        cx: &Client,
        event: Option<&Event>,
        attempt: u8,
        result: &Result<()>,
    ) -> Result<()> {
        let entry = Attempt {
            time: SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs(),
            event: event.map_or(0, |e| e.id),
            attempt,
            success: result.is_ok(),
            detail: result
                .as_ref()
                .err()
                .map(ToString::to_string)
                .unwrap_or_default(),
        };
        if let Some(event) = event
            && entry.success
        {
            self.progress.after = event.id;
            self.progress.epoch.clone_from(&event.epoch);
        }
        if self.progress.history.len() >= 100 {
            self.progress.history.pop_front();
        }
        let message = format!(
            "{} · #{} · 第 {} 次 · {}",
            entry.time,
            entry.event,
            entry.attempt,
            if entry.success {
                "成功"
            } else {
                &entry.detail
            }
        );
        self.progress.history.push_back(entry);
        self.persist()?;
        cx.show(self.progress.history.back().unwrap(), message)
    }
}

pub(super) fn status(options: &Options, path: &Path) -> Result<()> {
    let progress: Progress = serde_json::from_reader(File::open(path)?)?;
    options.print(&progress, serde_json::to_string_pretty(&progress)?)
}

pub(super) async fn backoff(attempt: u8) {
    sleep(Duration::from_secs(1 << attempt.min(5))).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn binds_and_locks_state() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let claim = || State::open(path.clone(), &["host", "repo", "url"]);
        let owner = claim().unwrap();
        assert!(claim().is_err());
        drop(owner);
        assert!(claim().is_ok());
        assert!(State::open(path, &["other", "repo", "url"]).is_err());
    }
}
