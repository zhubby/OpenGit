// [INPUT]: 服务模块与数据目录
// [OUTPUT]: 服务端可执行入口
// [POS]: 装配 gRPC 和离线命令
// [PROTOCOL]: Update this header on change, then check AGENTS.md

mod activity;
mod code;
mod git;
mod identity;
mod issues;
mod maintenance;
mod merge;
mod releases;
mod repos;
mod rpc;
mod store;
mod transport;
use store::*;
use tonic::transport::{Identity, Server, ServerTlsConfig};

fn main() -> anyhow::Result<()> {
    if std::env::args()
        .next()
        .is_some_and(|n| n.ends_with("pre-receive"))
    {
        return git::hook();
    }
    let root = std::env::var_os("ODYSSEY_DATA")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| "data".into());
    if let Some(action) = std::env::args().nth(1) {
        return maintenance::offline(&root, &action);
    }
    let app = App::open(&root)?;
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()?
        .block_on(serve(app))
}

async fn serve(app: App) -> anyhow::Result<()> {
    let addr: std::net::SocketAddr = std::env::var("ODYSSEY_LISTEN")
        .unwrap_or_else(|_| "127.0.0.1:50051".into())
        .parse()?;
    anyhow::ensure!(
        addr.ip().is_loopback() || !app.root.join("local-only").exists(),
        "review restored grants before remote access"
    );
    let mut server = Server::builder();
    match (
        std::env::var_os("ODYSSEY_CERT"),
        std::env::var_os("ODYSSEY_KEY"),
    ) {
        (Some(cert), Some(key)) => {
            server = server.tls_config(ServerTlsConfig::new().identity(Identity::from_pem(
                std::fs::read(cert)?,
                std::fs::read(key)?,
            )))?
        }
        (None, None) if addr.ip().is_loopback() => (),
        _ => anyhow::bail!("远程监听必须提供证书和私钥"),
    }
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    println!("odyssey {}", listener.local_addr()?);
    server
        .add_service(odyssey::api::odyssey_server::OdysseyServer::new(app))
        .serve_with_incoming_shutdown(
            tokio_stream::wrappers::TcpListenerStream::new(listener),
            async move {
                tokio::select! { _=term.recv()=>(),_=tokio::signal::ctrl_c()=>() }
            },
        )
        .await?;
    Ok(())
}
