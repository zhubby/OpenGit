// [INPUT]: gRPC 双向或无状态 Git 帧、HTTP 或 SSH 输入流与认证身份
// [OUTPUT]: 与维护互斥且按仓登记的 Git 会话、传输期间的只读授权复核与有界输出流
// [POS]: 阻塞线程运行协议，异步任务负责取消与撤权
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, store::*};
use opengit_git_protocol as wire;
use std::{
    io::{self, BufReader, BufWriter, Read, Write},
    sync::atomic::{AtomicBool, Ordering},
};
use tokio::{io::AsyncReadExt, sync::mpsc, time::timeout};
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
    write: bool,
    _lease: crate::upkeep::Lease,
}
impl Drop for Session {
    fn drop(&mut self) {
        if self.write {
            self.app.writes.lock().unwrap().remove(&self.repo.id);
        }
    }
}
pub struct Access {
    pub(crate) digest: String,
    pub(crate) login: Option<String>,
}

impl Access {
    pub fn anonymous() -> Self {
        Self {
            digest: String::new(),
            login: None,
        }
    }
    pub fn basic(login: String, token: &str) -> Self {
        Self {
            digest: hash(token),
            login: Some(login),
        }
    }
    pub async fn verified_key(app: &App, fingerprint: String) -> Result<Self, Status> {
        app.run(String::new(),move |c|{
            let id:String=c.db.query_row(
                "SELECT k.id FROM ssh_keys k JOIN principals p ON k.login=p.name JOIN ssh_policy s ON k.id=s.id WHERE k.fingerprint=? AND NOT p.disabled AND (s.expires=0 OR s.expires>?)",
                params![fingerprint,now()],|r|r.get(0))?;
            c.db.execute("UPDATE ssh_policy SET last_used=? WHERE id=?",params![now(),id])?;
            Ok(Self{digest:format!("ssh:{id}"),login:None})
        }).await
    }
}

pub fn repository_path(path: &str) -> Option<String> {
    let (owner, repo) = path.strip_prefix('/').unwrap_or(path).split_once('/')?;
    let repo = repo.strip_suffix(".git").unwrap_or(repo);
    Some(format!("{}/{}", name(owner).ok()?, name(repo).ok()?))
}

#[derive(Clone, Copy, PartialEq)]
pub enum Protocol {
    Grpc,
    GrpcV2,
    SshV2,
    AdvertiseV2,
    HttpV2,
    Ssh,
    Advertise,
    Http,
}

pub async fn open(
    app: &App,
    req: Request<tonic::Streaming<Frame>>,
) -> Result<Response<Stream<Frame>>, Status> {
    let digest = req
        .metadata()
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(hash)
        .unwrap_or_default();
    let mut input = req.into_inner();
    let first = timeout(Duration::from_secs(10), input.message())
        .await
        .map_err(|_| Status::deadline_exceeded("handshake"))??
        .ok_or_else(|| Status::invalid_argument("missing handshake"))?;
    use tokio_stream::StreamExt;
    if !first.data.is_empty() || first.ready || (first.advertise && !first.stateless) {
        return Err(Status::invalid_argument("invalid handshake"));
    }
    let frames = input.map(|result| {
        let frame = result.map_err(std::io::Error::other)?;
        if frame.data.len() > 65536
            || !frame.repo.is_empty()
            || frame.push
            || frame.ready
            || frame.stateless
            || frame.advertise
            || frame.protocol_v2
        {
            return Err(std::io::Error::other("invalid Git frame"));
        }
        Ok(std::io::Cursor::new(frame.data))
    });
    let reader = tokio_util::io::StreamReader::new(frames);
    let access = Access {
        digest,
        login: None,
    };
    let protocol = match (
        first.stateless,
        first.advertise,
        first.protocol_v2 && !first.push,
    ) {
        (true, true, true) => Protocol::AdvertiseV2,
        (true, true, false) => Protocol::Advertise,
        (true, false, true) => Protocol::HttpV2,
        (true, false, false) => Protocol::Http,
        (false, _, true) => Protocol::GrpcV2,
        (false, _, false) => Protocol::Grpc,
    };
    let mut stream = pack(app, access, first.repo, first.push, protocol, reader).await?;
    if !first.stateless {
        return Ok(Response::new(stream));
    }
    // HTTP mode omits the native gRPC handshake. Signal successful
    // authorization before the gateway starts sending the request body.
    Ok(pipe(move |tx| async move {
        tx.send(Ok(Frame {
            ready: true,
            ..Default::default()
        }))
        .await
        .map_err(|_| blocked("cancelled"))?;
        while let Some(frame) = stream.next().await {
            if tx.send(frame).await.is_err() {
                break;
            }
        }
        Ok(())
    }))
}

pub async fn pack(
    app: &App,
    access: Access,
    repo_key: String,
    push: bool,
    protocol: Protocol,
    mut input: impl tokio::io::AsyncRead + Unpin + Send + 'static,
) -> Result<Stream<Frame>, Status> {
    let Access {
        digest: original,
        login,
    } = access;
    let (digest, grant) = app.imports.resolve(&original);
    let initial = grant.clone();
    let permit = app
        .streams
        .clone()
        .try_acquire_owned()
        .map_err(|_| full())?;
    let app = app.clone();
    let write = push && protocol != Protocol::Advertise;
    let session = app
        .execute_scoped(digest.clone(), false, Some(repo_key.clone()), move |c| {
            if let Some(login) = login {
                ensure!(c.user.eq_ignore_ascii_case(&login), unauth());
            }
            c.require_any(if push {
                &["git:write", "code:write"]
            } else {
                &["git:read", "code:read"]
            })?;
            if push {
                crate::security::space(c.root, 0)?;
            }
            let repo = c.git_repo(&repo_key, if push { 3 } else { 1 })?;
            if !push {
                ensure!(
                    !crate::path_rules::has_rules(c, &repo, "read")?,
                    blocked("Git fetch is unavailable while path rules are active")
                );
            }
            if let Some(grant) = initial {
                ensure!(
                    matches!(protocol, Protocol::Grpc | Protocol::GrpcV2),
                    denied()
                );
                grant.check(c, &repo, push)?;
            }
            if !push && !matches!(protocol, Protocol::Advertise | Protocol::AdvertiseV2) {
                c.access_log("git.fetch", &repo.id)?;
            }
            let app = c.app.unwrap().clone();
            let lease = app.upkeep.access(&repo.id)?;
            if write {
                c.writable(&repo.id)?;
                app.writes.lock().unwrap().insert(repo.id.clone());
            }
            Ok(Session {
                app,
                repo,
                write,
                _lease: lease,
            })
        })
        .await?;
    let (tx, rx) = mpsc::channel(8);
    if matches!(protocol, Protocol::Grpc | Protocol::GrpcV2) {
        tx.try_send(Ok(Frame {
            ready: true,
            ..Default::default()
        }))
        .map_err(|_| full())?;
    }
    let (send, recv) = mpsc::channel(4);
    let cancel = Arc::new(AtomicBool::new(false));
    let id = session.repo.id.clone();
    let mut work = tokio::task::spawn_blocking({
        let tx = tx.clone();
        let cancel = cancel.clone();
        let restricted = grant.is_some();
        move || {
            let _permit = permit;
            let mut reader = BufReader::new(Incoming {
                app: session.app.clone(),
                recv,
                chunk: io::Cursor::default(),
            });
            let mut out = BufWriter::with_capacity(
                65536,
                Outgoing {
                    app: session.app.clone(),
                    tx,
                    cancel: cancel.clone(),
                },
            );
            let repo =
                git2::Repository::open_bare(session.app.root.join("repos").join(&session.repo.id))?;
            let v2 = matches!(
                protocol,
                Protocol::GrpcV2 | Protocol::HttpV2 | Protocol::AdvertiseV2 | Protocol::SshV2
            );
            if v2 {
                if protocol != Protocol::HttpV2 {
                    wire::advertise_v2(&mut out)?;
                }
                if protocol != Protocol::AdvertiseV2 {
                    let mode = if restricted {
                        wire::SessionMode::RefsOnly
                    } else if protocol == Protocol::HttpV2 {
                        wire::SessionMode::Http
                    } else {
                        wire::SessionMode::Connected
                    };
                    wire::serve_v2(&repo, &mut reader, &mut out, mode)?;
                }
            } else {
                if protocol != Protocol::Http {
                    wire::advertise(&repo, push, &mut out)?;
                }
                if protocol != Protocol::Advertise {
                    if push {
                        wire::receive_with_policy(
                            &repo,
                            &mut reader,
                            &mut out,
                            session.repo.quota as u64,
                            restricted,
                            |ops, stage, options| {
                                ensure!(!cancel.load(Ordering::Acquire), blocked("cancelled"));
                                git::publish(
                                    &session.app,
                                    &original,
                                    &session.repo.id,
                                    ops,
                                    stage,
                                    options,
                                    &cancel,
                                )
                            },
                        )?;
                    } else if !restricted {
                        wire::send(&repo, &mut reader, &mut out, protocol == Protocol::Http)?;
                    }
                }
            }
            out.flush()?;
            drop(repo);
            drop(session);
            Ok::<_, anyhow::Error>(())
        }
    });
    tokio::spawn(async move {
        let upload = async move {
            loop {
                let mut buf = vec![0; 65536];
                let n = input.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                buf.truncate(n);
                if send.send(buf).await.is_err() {
                    break;
                }
            }
            drop(send);
            std::future::pending::<R<()>>().await
        };
        let validate = async {
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let repo = id.clone();
                let grant = grant.clone();
                if let Err(e) = app
                    .execute(digest.clone(), true, move |c| {
                        let current = c.repo(&repo, if push { 3 } else { 1 })?;
                        if let Some(grant) = grant {
                            grant.check(c, &current, push)?;
                        }
                        Ok(())
                    })
                    .await
                {
                    break Err::<(), anyhow::Error>(e.into());
                }
            }
        };
        let result = tokio::select! {
            _=tx.closed()=>Err(blocked("cancelled")),
            _=tokio::time::sleep(Duration::from_secs(900))=>Err(blocked("session timeout")),
            res=upload=>res,
            res=validate=>res,
            res=&mut work=>res.unwrap_or_else(|_|Err(blocked("Git worker aborted"))),
        };
        if let Err(e) = result {
            cancel.store(true, Ordering::Release);
            let _ = tx.send(Err(status(e))).await;
        }
    });
    Ok(Stream::new(rx))
}
struct Incoming {
    app: App,
    recv: mpsc::Receiver<Vec<u8>>,
    chunk: io::Cursor<Vec<u8>>,
}
impl Read for Incoming {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.chunk.position() as usize == self.chunk.get_ref().len() {
            let Some(chunk) = self.recv.blocking_recv() else {
                return Ok(0);
            };
            self.chunk = io::Cursor::new(chunk);
        }
        let n = Read::read(&mut self.chunk, buf)?;
        self.app
            .limits
            .incoming
            .fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}
struct Outgoing {
    app: App,
    tx: SendTo<Frame>,
    cancel: Arc<AtomicBool>,
}
impl Write for Outgoing {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        let n = buf.len().min(65536);
        self.app
            .limits
            .outgoing
            .fetch_add(n as u64, Ordering::Relaxed);
        self.tx
            .blocking_send(Ok(Frame {
                data: buf[..n].to_vec(),
                ..Default::default()
            }))
            .map_err(|_| io::ErrorKind::BrokenPipe)?;
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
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
