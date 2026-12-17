// [INPUT]: 主机、TLS 设置和当前用户的登录文件
// [OUTPUT]: 受信 gRPC 连接、单主机凭证和隔离登录与数据库密钥的 Git 命令
// [POS]: og 与 Git 适配器共用连接规则。凭证不进入 URL 或参数
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::PathBuf,
    time::Duration,
};
use tonic::transport::{Certificate, Channel, ClientTlsConfig};

pub fn git_command() -> std::process::Command {
    let mut cmd = std::process::Command::new("git");
    for key in [
        "BOOTSTRAP",
        "BOOTSTRAP_FILE",
        "RECOVERY_TOKEN",
        "TOKEN",
        "DATABASE_URL",
        "DATABASE_URL_FILE",
        "DATABASE_CA",
    ] {
        cmd.env_remove(format!("OPENGIT_{key}"));
    }
    cmd
}

#[derive(Serialize, Deserialize)]
pub struct Server {
    pub host: String,
    pub plaintext: bool,
    pub ca: Option<PathBuf>,
}

impl Server {
    pub async fn connect(&self) -> Result<Channel> {
        let host = &self.host;
        let address = host
            .parse::<http::uri::Authority>()
            .context("服务器地址应为 host:port")?;
        ensure!(
            !address.host().is_empty()
                && address.port_u16().is_some_and(|p| p > 0)
                && !host.contains('@'),
            "服务器地址应为 host:port"
        );
        let scheme = if self.plaintext {
            ensure!(
                host.parse::<std::net::SocketAddr>()
                    .is_ok_and(|a| a.ip().is_loopback()),
                "明文连接仅允许回环 IP 地址"
            );
            ensure!(self.ca.is_none(), "明文连接不能使用 CA");
            "http"
        } else {
            "https"
        };
        let mut endpoint = Channel::from_shared(format!("{scheme}://{host}"))?
            .connect_timeout(Duration::from_secs(10));
        if !self.plaintext {
            let mut tls = ClientTlsConfig::new().with_native_roots();
            if let Some(path) = &self.ca {
                tls = tls.ca_certificate(Certificate::from_pem(
                    fs::read(path).context("无法读取 CA 文件")?,
                ));
            }
            endpoint = endpoint.tls_config(tls)?;
        }
        endpoint
            .connect()
            .await
            .with_context(|| format!("无法连接 {scheme}://{host}"))
    }
}

#[derive(Serialize, Deserialize)]
pub struct Session {
    pub server: Server,
    pub token: String,
}

pub fn session_path() -> Result<PathBuf> {
    let dir = env::var_os("OPENGIT_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| env::var_os("XDG_CONFIG_HOME").map(|p| PathBuf::from(p).join("opengit")))
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".config/opengit")))
        .context("请设置 OPENGIT_CONFIG_DIR 或 HOME")?;
    ensure!(dir.is_absolute(), "配置目录必须使用绝对路径");
    Ok(dir.join("session.json"))
}

impl Session {
    pub fn load() -> Result<Option<Self>> {
        let path = session_path()?;
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        ensure!(
            meta.is_file() && meta.permissions().mode() & 0o077 == 0,
            "登录文件必须为仅当前用户可读的普通文件"
        );
        serde_json::from_reader(fs::File::open(path)?)
            .map(Some)
            .context("登录文件损坏，请重新登录")
    }

    // 在消耗一次性激活密钥或邀请码之前检查目标目录。
    pub fn prepare_login() -> Result<tempfile::NamedTempFile> {
        let path = session_path()?;
        ensure!(!path.is_dir(), "登录文件路径不可用");
        let dir = path.parent().unwrap();
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)?;
        ensure!(
            fs::metadata(dir)?.permissions().mode() & 0o022 == 0,
            "登录目录允许其他用户写入"
        );
        Ok(tempfile::NamedTempFile::new_in(dir)?)
    }

    pub fn save(&self, mut tmp: tempfile::NamedTempFile) -> Result<()> {
        serde_json::to_writer(&mut tmp, self)?;
        tmp.as_file().sync_all()?;
        tmp.persist(session_path()?)?;
        Ok(())
    }
}
