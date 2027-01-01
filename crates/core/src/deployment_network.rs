// [INPUT]: 部署方设置的监听地址、证书目录、救援开关和管理员保存的端口与证书选择
// [OUTPUT]: 校验后的启动参数和不含地址、文件路径或密钥的运行状态
// [POS]: 仅服务启动时应用覆盖值，写配置时使用同一套校验，禁止在线开启监听器或改变绑定 IP
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{config, store::*};
use rustix::fs::{Mode, OFlags, openat};
use rustls::{
    pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
    sign::CertifiedKey,
};
use std::{fs::File, io::Read, net::SocketAddr};

type Identity = (Vec<u8>, Vec<u8>);

pub struct Listeners {
    pub grpc: SocketAddr,
    pub http: Option<SocketAddr>,
    pub ssh: Option<SocketAddr>,
    pub metrics: Option<SocketAddr>,
    pub tls: Option<Identity>,
    pub runtime: DeploymentRuntime,
}

fn profile_name(name: &str) -> bool {
    name.len() <= 64
        && name
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

fn profile_directory() -> Option<PathBuf> {
    config("TLS_PROFILES_DIR")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

pub(crate) fn tls_profiles() -> Vec<String> {
    profile_directory()
        .as_deref()
        .map(profile_names)
        .unwrap_or_default()
}

fn profile_names(root: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut names: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            (profile_name(&name)
                && entry.file_type().ok()?.is_dir()
                && ["cert.pem", "key.pem"].iter().all(|file| {
                    fs::symlink_metadata(entry.path().join(file)).is_ok_and(|m| m.is_file())
                }))
            .then_some(name)
        })
        .collect();
    names.sort_unstable();
    names
}

// 目录和文件分别以 NOFOLLOW 打开并使用同一目录句柄，限制证书轮换期间的路径变化。
fn profile_identity(root: &Path, name: &str) -> R<Identity> {
    ensure!(profile_name(name), bad("tls_profile"));
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let dir = openat(
        File::open(root)?,
        name,
        flags | OFlags::DIRECTORY,
        Mode::empty(),
    )?;
    let read = |file: &str| -> R<Vec<u8>> {
        const LIMIT: u64 = 1024 * 1024;
        let input = File::from(openat(&dir, file, flags, Mode::empty())?);
        ensure!(input.metadata()?.is_file(), bad("tls_profile"));
        let mut bytes = Vec::new();
        input.take(LIMIT + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= LIMIT as usize, bad("tls_profile"));
        Ok(bytes)
    };
    let cert = read("cert.pem")?;
    let key = read("key.pem")?;
    let certs = CertificateDer::pem_slice_iter(&cert).collect::<Result<Vec<_>, _>>()?;
    let private = PrivateKeyDer::from_pem_slice(&key)?;
    let signer = rustls::crypto::ring::sign::any_supported_type(&private)?;
    CertifiedKey::new(certs, signer).keys_match()?;
    Ok((cert, key))
}

fn tls_identity(profile: &str) -> R<Option<Identity>> {
    if !profile.is_empty() {
        let dir = profile_directory().ok_or_else(|| bad("tls_profile"))?;
        return profile_identity(&dir, profile)
            .map(Some)
            .map_err(|_| bad("tls_profile"));
    }
    match (config("CERT"), config("KEY")) {
        (Some(cert), Some(key)) => Ok(Some((fs::read(cert)?, fs::read(key)?))),
        (None, None) => Ok(None),
        _ => Err(bad("both OPENGIT_CERT and OPENGIT_KEY are required")),
    }
}

fn address(env: &str, port: u32) -> R<Option<SocketAddr>> {
    let configured = config(env).or_else(|| (env == "LISTEN").then(|| "127.0.0.1:50051".into()));
    override_port(
        configured
            .map(|value| value.to_string_lossy().parse())
            .transpose()?,
        port,
    )
}

fn override_port(configured: Option<SocketAddr>, port: u32) -> R<Option<SocketAddr>> {
    let Some(mut socket) = configured else {
        ensure!(port == 0, bad("listener disabled"));
        return Ok(None);
    };
    if port != 0 {
        socket.set_port(u16::try_from(port).map_err(|_| bad("invalid listener port"))?);
    }
    Ok(Some(socket))
}

fn check_addresses(addresses: &[SocketAddr]) -> R<()> {
    for (index, a) in addresses.iter().enumerate() {
        if a.port() == 0 {
            continue;
        }
        for b in &addresses[..index] {
            let ip = a.ip().to_canonical();
            let other = b.ip().to_canonical();
            let overlap = ip == other
                || (ip.is_unspecified() && (ip.is_ipv6() || other.is_ipv4()))
                || (other.is_unspecified() && (other.is_ipv6() || ip.is_ipv4()));
            ensure!(
                a.port() != b.port() || !overlap,
                bad("listener port conflict")
            );
        }
    }
    Ok(())
}

fn resolve(settings: DeploymentNetwork, overrides_disabled: bool) -> R<Listeners> {
    let grpc = address("LISTEN", settings.grpc_port)?.ok_or_else(|| bad("grpc_port"))?;
    let http = address("GIT_HTTP_LISTEN", settings.git_http_port)?;
    let ssh = address("GIT_SSH_LISTEN", settings.git_ssh_port)?;
    let metrics = address("METRICS_LISTEN", settings.metrics_port)?;
    check_addresses(
        &[Some(grpc), http, ssh, metrics]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>(),
    )?;
    let tls = tls_identity(&settings.tls_profile)?;
    ensure!(
        tls.is_some()
            || [Some(grpc), http, metrics]
                .into_iter()
                .flatten()
                .all(|a| a.ip().is_loopback()),
        bad("远程监听必须提供证书和私钥")
    );
    Ok(Listeners {
        grpc,
        http,
        ssh,
        metrics,
        runtime: DeploymentRuntime {
            applied: Some(settings),
            tls_enabled: tls.is_some(),
            overrides_disabled,
            ..Default::default()
        },
        tls,
    })
}

pub(crate) fn validate(network: &DeploymentNetwork) -> R<()> {
    resolve(network.clone(), false).map(|_| ())
}

pub fn listeners(app: &App) -> R<Listeners> {
    let disabled = config("IGNORE_NETWORK_OVERRIDES").is_some_and(|value| value == "1");
    let network = if disabled {
        DeploymentNetwork::default()
    } else {
        app.deployment_network()?
    };
    resolve(network, disabled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn overrides_only_change_enabled_listener_ports() {
        let original = "[::1]:8443".parse::<SocketAddr>().unwrap();
        assert_eq!(override_port(Some(original), 0).unwrap(), Some(original));
        let changed = override_port(Some(original), 65535).unwrap().unwrap();
        assert_eq!(changed.ip(), original.ip());
        assert_eq!(changed.port(), 65535);
        assert!(override_port(Some(original), 65536).is_err());
        assert!(override_port(None, 0).unwrap().is_none());
        assert!(override_port(None, 8443).is_err());
    }

    #[test]
    fn listener_ports_detect_conflicts_and_allow_ephemeral_binds() {
        let local: SocketAddr = "127.0.0.1:443".parse().unwrap();
        for address in [
            "127.0.0.1:443",
            "0.0.0.0:443",
            "[::]:443",
            "[::ffff:127.0.0.1]:443",
        ] {
            assert!(check_addresses(&[local, address.parse().unwrap()]).is_err());
        }
        let any: SocketAddr = "127.0.0.1:0".parse().unwrap();
        assert!(check_addresses(&[any, any, local, "127.0.0.2:443".parse().unwrap()]).is_ok());
    }

    #[test]
    fn certificate_profiles_reject_traversal_symlinks_and_mismatched_keys() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let dir = root.join("test-1.internal");
        fs::create_dir(&dir).unwrap();
        for value in [
            "",
            ".",
            "..",
            "a/../b",
            "/tmp",
            "a\\b",
            ".hidden",
            &"x".repeat(65),
        ] {
            assert!(!profile_name(value));
        }
        // 在临时目录内生成短期测试身份，避免将私钥或固定证书加入仓库。
        for name in ["first", "second"] {
            let output = std::process::Command::new("openssl")
                .current_dir(root)
                .args([
                    "req",
                    "-new",
                    "-x509",
                    "-nodes",
                    "-newkey",
                    "ec",
                    "-pkeyopt",
                    "ec_paramgen_curve:prime256v1",
                    "-subj",
                    "/CN=localhost",
                    "-days",
                    "1",
                    "-keyout",
                    &format!("{name}.key"),
                    "-out",
                    &format!("{name}.crt"),
                ])
                .output()
                .unwrap();
            assert!(output.status.success());
        }
        fs::copy(root.join("first.crt"), dir.join("cert.pem")).unwrap();
        fs::copy(root.join("first.key"), dir.join("key.pem")).unwrap();
        assert!(profile_identity(root, "test-1.internal").is_ok());
        symlink(&dir, root.join("linked")).unwrap();
        assert!(profile_identity(root, "linked").is_err());
        assert_eq!(profile_names(root), ["test-1.internal"]);
        fs::copy(root.join("second.key"), dir.join("key.pem")).unwrap();
        assert!(profile_identity(root, "test-1.internal").is_err());
        fs::remove_file(dir.join("key.pem")).unwrap();
        symlink(root.join("first.key"), dir.join("key.pem")).unwrap();
        assert!(profile_identity(root, "test-1.internal").is_err());
        assert!(profile_names(root).is_empty());
    }
}
