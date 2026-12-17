// [INPUT]: Git 双向帧、会话凭证与仓库写入占用
// [OUTPUT]: Git 传输和有界服务端流
// [POS]: 只允许裸仓库的上传与接收进程，结束后核对推送
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, store::*};
use std::{os::unix::fs::PermissionsExt, process::Stdio};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::mpsc,
    time::timeout,
};
pub type Stream<T> = tokio_stream::wrappers::ReceiverStream<Result<T, Status>>;
pub type SendTo<T> = mpsc::Sender<Result<T, Status>>;
pub fn pipe<T: Send + 'static, F: Future<Output = R<()>> + Send + 'static>(
    work: impl FnOnce(SendTo<T>) -> F + Send + 'static,
) -> Response<Stream<T>> {
    let (tx, rx) = mpsc::channel(8);
    tokio::spawn(async move {
        let action = work(tx.clone());
        tokio::select! {
        _=tx.closed()=>(),
        outcome=action=>if let Err(e)=outcome{let _=tx.send(Err(status(e))).await;}
        }
    });
    Response::new(Stream::new(rx))
}
struct Session {
    app: App,
    repo: Repository,
    hooks: Option<tempfile::TempDir>,
}
impl Drop for Session {
    fn drop(&mut self) {
        if self.hooks.is_some() {
            self.app.writes.lock().unwrap().remove(&self.repo.id);
        }
    }
}
fn receive_hooks(root: &Path) -> R<tempfile::TempDir> {
    let hook = root.join("hooks/pre-receive");
    let exe = std::env::current_exe()?;
    ensure!(
        fs::read_link(&hook).is_ok_and(|target| target == exe)
            && fs::metadata(&exe).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0),
        blocked("invalid pre-receive hook")
    );
    // 固定本次会话使用的钩子。共享链接在传输中被删除时 Git 仍会执行策略。
    let hooks = tempfile::tempdir_in(root.join("tmp"))?;
    std::os::unix::fs::symlink(exe, hooks.path().join("pre-receive"))?;
    Ok(hooks)
}
pub async fn open(
    app: &App,
    req: Request<tonic::Streaming<Frame>>,
) -> Result<Response<Stream<Frame>>, Status> {
    let digest = bearer(&req)?;
    let mut input = req.into_inner();
    let first = timeout(Duration::from_secs(10), input.message())
        .await
        .map_err(|_| Status::deadline_exceeded("handshake"))??
        .ok_or_else(|| Status::invalid_argument("missing handshake"))?;
    let permit = app
        .streams
        .clone()
        .try_acquire_owned()
        .map_err(|_| full())?;
    let app = app.clone();
    let push = first.push;
    let session = app
        .run(digest.clone(), move |c| {
            let repo = c.repo(&first.repo, if push { 3 } else { 1 })?;
            let app = c.app.unwrap().clone();
            let hooks = if push {
                c.writable(&repo.id)?;
                let hooks = receive_hooks(&app.root)?;
                app.writes.lock().unwrap().insert(repo.id.clone());
                Some(hooks)
            } else {
                None
            };
            Ok(Session { app, repo, hooks })
        })
        .await?;
    let dir = app.root.join("repos").join(&session.repo.id);
    let mut command = git::cmd(&dir);
    if let Some(hooks) = &session.hooks {
        command
            .arg("-c")
            .arg(format!(
                "core.hooksPath={}",
                hooks
                    .path()
                    .to_str()
                    .ok_or_else(|| Status::failed_precondition("invalid hooks path"))?
            ))
            .args([
                "-c",
                "receive.fsckObjects=true",
                "-c",
                &format!("receive.maxInputSize={}", session.repo.quota),
                "receive-pack",
                ".",
            ])
            .env("ODY_REPO", &session.repo.id)
            .env("ODY_ROOT", &*app.root)
            .env("ODY_DIGEST", &digest);
    } else {
        command.args(["upload-pack", "."]);
    }
    let mut child = tokio::process::Command::from(command)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| Status::internal("git unavailable"))?;
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel(8);
    tokio::spawn(async move {
        let _permit = permit;
        let pump = async {
            tx.send(Ok(Frame {
                ready: true,
                ..Default::default()
            }))
            .await?;
            // 两个方向独立推进。客户端半关闭时仍要读完 Git 的最终状态。
            let upstream = async move {
                while let Some(frame) = input.message().await? {
                    ensure!(
                        frame.data.len() <= 65536
                            && frame.repo.is_empty()
                            && !frame.push
                            && !frame.ready,
                        bad("invalid frame")
                    );
                    stdin.write_all(&frame.data).await?;
                }
                drop(stdin);
                std::future::pending::<R<()>>().await
            };
            let downstream = async {
                let mut buf = vec![0; 65536];
                loop {
                    let n = stdout.read(&mut buf).await?;
                    if n == 0 {
                        return Ok::<_, anyhow::Error>(());
                    }
                    tx.send(Ok(Frame {
                        data: buf[..n].into(),
                        ..Default::default()
                    }))
                    .await?;
                }
            };
            let validate = async {
                loop {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    let key = session.repo.id.clone();
                    if let Err(e) = app
                        .run(digest.clone(), move |c| {
                            c.repo(&key, if push { 3 } else { 1 })
                        })
                        .await
                    {
                        break Err::<(), anyhow::Error>(e.into());
                    }
                }
            };
            tokio::select! {
                _ = tx.closed() => return Err(blocked("cancelled")),
                result = validate => result?,
                result = upstream => result?,
                result = downstream => result?,
            }
            ensure!(child.wait().await?.success(), blocked("git failed"));
            Ok::<_, anyhow::Error>(())
        };
        let mut result = timeout(Duration::from_secs(900), pump)
            .await
            .unwrap_or_else(|_| Err(blocked("session timeout")));
        if result.is_err() {
            let _ = child.kill().await;
        }
        if push {
            let r = session.repo.clone();
            if let Err(e) = app.run(String::new(), move |c| git::finish(c, &r)).await {
                result = Err(e.into())
            }
        }
        drop(session);
        if let Err(e) = result {
            let _ = tx.send(Err(status(e))).await;
        }
    });
    Ok(Response::new(Stream::new(rx)))
}
pub async fn guard(app: &App, digest: &str, key: &str) -> R<()> {
    let key = key.to_owned();
    app.run(digest.to_owned(), move |c| {
        c.repo(&key, 1)?;
        Ok(())
    })
    .await?;
    Ok(())
}
