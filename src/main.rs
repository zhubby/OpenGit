// [INPUT]: 服务配置、libgit2 全局选项与OpenGit gRPC 服务
// [OUTPUT]: 服务端可执行入口
// [POS]: 统一校验监听范围，装配 gRPC、Git HTTP、SSH、实例后台任务与离线入口
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use opengit_core::{App, config};
use std::net::SocketAddr;
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use tonic::transport::{Identity, Server, ServerTlsConfig};

fn main() -> anyhow::Result<()> {
    // SAFETY: libgit2 的全局配置只能在单线程阶段写入。
    // 必须早于任何仓库访问、维护命令和 Tokio 线程创建。
    unsafe {
        git2::opts::set_mwindow_size(16 * 1024 * 1024)?;
        git2::opts::set_mwindow_mapped_limit(128 * 1024 * 1024)?;
        git2::opts::set_cache_max_size(64 * 1024 * 1024)?;
    }
    let root = config("DATA")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| "data".into());
    if let Some(action) = std::env::args().nth(1) {
        return opengit_core::offline(&root, &action);
    }
    let app = App::open(&root)?;
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()?
        .block_on(serve(app))
}

async fn bind(addr: SocketAddr, app: &App, tls_required: bool) -> anyhow::Result<TcpListener> {
    if !addr.ip().is_loopback() {
        anyhow::ensure!(
            !app.root.join("local-only").try_exists()?,
            "review restored grants before remote access"
        );
        anyhow::ensure!(!tls_required, "远程监听必须提供证书和私钥");
    }
    Ok(TcpListener::bind(addr).await?)
}

async fn serve(app: App) -> anyhow::Result<()> {
    let mut server = Server::builder();
    let tls = match (config("CERT"), config("KEY")) {
        (Some(cert), Some(key)) => {
            let cert = std::fs::read(cert)?;
            let key = std::fs::read(key)?;
            server = server
                .tls_config(ServerTlsConfig::new().identity(Identity::from_pem(&cert, &key)))?;
            Some((cert, key))
        }
        (None, None) => None,
        _ => anyhow::bail!("远程监听必须提供证书和私钥"),
    };
    let addr = config("LISTEN")
        .unwrap_or_else(|| "127.0.0.1:50051".into())
        .to_string_lossy()
        .parse()?;
    let listener = bind(addr, &app, tls.is_none()).await?;
    let mut ready = format!("opengit {}", listener.local_addr()?);
    let mut services = tokio::task::JoinSet::new();
    if let Some(addr) = config("METRICS_LISTEN") {
        let metrics = bind(addr.to_string_lossy().parse()?, &app, tls.is_none()).await?;
        ready.push_str(&format!(" metrics={}", metrics.local_addr()?));
        services.spawn(opengit_http::serve_metrics(
            metrics,
            app.clone(),
            tls.clone(),
        ));
    }
    if let Some(addr) = config("GIT_HTTP_LISTEN") {
        let http = bind(addr.to_string_lossy().parse()?, &app, tls.is_none()).await?;
        ready.push_str(&format!(" http={}", http.local_addr()?));
        services.spawn(opengit_http::serve(http, app.clone(), tls.clone()));
    }
    if let Some(addr) = config("GIT_SSH_LISTEN") {
        let ssh = bind(addr.to_string_lossy().parse()?, &app, false).await?;
        let key = opengit_ssh::host_key(&app)?;
        ready.push_str(&format!(" ssh={}", ssh.local_addr()?));
        services.spawn(opengit_ssh::serve(ssh, app.clone(), key));
    }
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let shutdown = CancellationToken::new();
    let mut background = tokio::task::JoinSet::new();
    app.start_background_tasks(&mut background, shutdown.clone());
    println!("{ready}");
    let grpc = server
        .add_service(opengit_proto::api::open_git_server::OpenGitServer::new(app))
        .serve_with_incoming_shutdown(
            tokio_stream::wrappers::TcpListenerStream::new(listener),
            async move {
                tokio::select! { _=term.recv()=>(),_=tokio::signal::ctrl_c()=>() }
            },
        );
    let result = tokio::select! {
        result = grpc => result.map_err(Into::into),
        Some(result) = services.join_next() => result.unwrap_or_else(|error| Err(error.into())),
        Some(result) = background.join_next() => result.unwrap_or_else(|error| Err(error.into())),
    };
    opengit_core::shutdown_background_tasks(&mut background, shutdown).await;
    services.shutdown().await;
    result
}
