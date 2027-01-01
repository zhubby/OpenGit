// [INPUT]: 部署监听地址、持久化端口与证书组、libgit2 全局选项与 OpenGit gRPC 服务
// [OUTPUT]: 服务端可执行入口与实际绑定的脱敏运行状态
// [POS]: 统一校验监听范围，装配 gRPC、Git HTTP、SSH、独立指标端口、实例后台任务与离线入口
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use opengit_core::{App, config, deployment_network};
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
    let listeners = deployment_network::listeners(&app)?;
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()?
        .block_on(serve(app, listeners))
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

async fn serve(app: App, listeners: deployment_network::Listeners) -> anyhow::Result<()> {
    let mut server = Server::builder();
    let tls = listeners.tls;
    if let Some((cert, key)) = &tls {
        server =
            server.tls_config(ServerTlsConfig::new().identity(Identity::from_pem(cert, key)))?;
    }
    let listener = bind(listeners.grpc, &app, tls.is_none()).await?;
    let mut runtime = listeners.runtime;
    let mut active = runtime.applied.clone().unwrap_or_default();
    active.grpc_port = listener.local_addr()?.port().into();
    let mut ready = format!("opengit {}", listener.local_addr()?);
    let mut services = tokio::task::JoinSet::new();
    if let Some(addr) = listeners.http {
        let http = bind(addr, &app, tls.is_none()).await?;
        active.git_http_port = http.local_addr()?.port().into();
        ready.push_str(&format!(" http={}", http.local_addr()?));
        services.spawn(opengit_http::serve(http, app.clone(), tls.clone()));
    }
    if let Some(addr) = listeners.ssh {
        let ssh = bind(addr, &app, false).await?;
        let key = opengit_ssh::host_key(&app)?;
        active.git_ssh_port = ssh.local_addr()?.port().into();
        ready.push_str(&format!(" ssh={}", ssh.local_addr()?));
        services.spawn(opengit_ssh::serve(ssh, app.clone(), key));
    }
    if let Some(addr) = listeners.metrics {
        let metrics = bind(addr, &app, tls.is_none()).await?;
        active.metrics_port = metrics.local_addr()?.port().into();
        ready.push_str(&format!(" metrics={}", metrics.local_addr()?));
        services.spawn(opengit_http::serve_metrics(metrics, app.clone(), tls));
    }
    runtime.active = Some(active);
    app.network
        .set(runtime)
        .map_err(|_| anyhow::anyhow!("listeners already initialized"))?;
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
