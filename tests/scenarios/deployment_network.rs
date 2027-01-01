// [INPUT]: 临时实例、受限令牌、回环监听器和本地签发的 TLS 证书组
// [OUTPUT]: 部署权限、版本冲突、审计、端口和证书重启切换、救援启动与清空覆盖回归
// [POS]: 真实 gRPC 客户端从进程输出读取绑定地址，通过独立 CA 校验已切换的服务
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use deployment_patch::Change;
use std::net::SocketAddr;

fn command(root: &Path) -> Command {
    let mut cmd = Command::new(SERVER);
    cmd.env("OPENGIT_TLS_PROFILES_DIR", root.join("profiles"))
        .env("OPENGIT_GIT_HTTP_LISTEN", "127.0.0.1:0")
        .env("OPENGIT_METRICS_LISTEN", "127.0.0.1:0")
        .env_remove("OPENGIT_GIT_SSH_LISTEN")
        .env_remove("OPENGIT_IGNORE_NETWORK_OVERRIDES")
        .env_remove("OPENGIT_CERT")
        .env_remove("OPENGIT_KEY");
    cmd
}

fn patch(revision: u64, network: DeploymentNetwork) -> DeploymentPatch {
    DeploymentPatch {
        revision,
        change: Some(Change::Network(network)),
    }
}

#[tokio::test]
async fn network_admin_restart_and_rescue() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let data = root.join("data");
    let profile = root.join("profiles/next");
    fs::create_dir(root.join("profiles")).unwrap();
    assert!(
        Command::new("sh")
            .arg("deploy/init-local.sh")
            .arg(&profile)
            .status()
            .unwrap()
            .success()
    );
    fs::rename(profile.join("tls.crt"), profile.join("cert.pem")).unwrap();
    fs::rename(profile.join("tls.key"), profile.join("key.pem")).unwrap();

    let (server, mut c, addresses) = spawn_server(&data, command(root)).await;
    let token = activate(&mut c).await;
    let user = invite(&mut c, &token).await;
    let scoped = call!(
        c,
        &token,
        mint_token,
        TokenSpec {
            role: 5,
            scopes: vec!["events:read".into()],
            ..Default::default()
        }
    )
    .token;
    for other in [&user, &scoped] {
        assert_eq!(
            c.get_deployment_settings(req(other, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.update_deployment_settings(req(other, patch(0, DeploymentNetwork::default())))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
    }
    let initial = call!(c, &token, get_deployment_settings, Empty {});
    let runtime = initial.runtime.unwrap();
    assert_eq!(initial.revision, 0);
    assert_eq!(runtime.tls_profiles, ["next"]);
    assert!(!runtime.tls_enabled);
    let active = runtime.active.as_ref().unwrap();
    let port = |s: &str| u32::from(s.parse::<SocketAddr>().unwrap().port());
    assert_eq!(active.grpc_port, port(&server.1));
    assert_eq!(active.git_http_port, port(&addresses[0]));
    assert_eq!(active.metrics_port, port(&addresses[1]));
    assert_eq!(active.git_ssh_port, 0);
    for invalid in [
        DeploymentNetwork {
            grpc_port: 65536,
            ..Default::default()
        },
        DeploymentNetwork {
            git_ssh_port: 2222,
            ..Default::default()
        },
        DeploymentNetwork {
            grpc_port: 50051,
            metrics_port: 50051,
            ..Default::default()
        },
        DeploymentNetwork {
            tls_profile: "missing".into(),
            ..Default::default()
        },
    ] {
        assert_eq!(
            c.update_deployment_settings(req(&token, patch(0, invalid)))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    // 首次进程已占用此端口，重启时先绑定 gRPC，其他监听器继续使用随机端口。
    let desired = DeploymentNetwork {
        grpc_port: active.git_http_port,
        tls_profile: "next".into(),
        ..Default::default()
    };
    let saved = call!(
        c,
        &token,
        update_deployment_settings,
        patch(0, desired.clone())
    );
    assert_eq!(saved.revision, 1);
    assert_eq!(saved.runtime.as_ref(), Some(&runtime));
    assert_eq!(saved.network.as_ref(), Some(&desired));
    assert_eq!(
        c.update_deployment_settings(req(&token, patch(0, DeploymentNetwork::default())))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(call!(c, &token, get_deployment_settings, Empty {}), saved);
    let events = call!(c, &token, list_access_log, Page::default());
    assert_eq!(
        events
            .events
            .iter()
            .filter(|e| e.action == "deployment.network.updated" && e.actor == "alice")
            .count(),
        1
    );
    drop(server);

    let mut child = command(root)
        .env("PATH", "")
        .env("OPENGIT_DATA", &data)
        .env("OPENGIT_LISTEN", "127.0.0.1:0")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let server = Server(child, line.split_whitespace().nth(1).unwrap().into());
    assert_eq!(port(&server.1), desired.grpc_port);
    let channel = opengit_remote::client::Server {
        host: server.1.clone(),
        ca: Some(profile.join("ca.crt")),
        plaintext: false,
    }
    .connect()
    .await
    .unwrap();
    let mut c = Client::new(channel);
    let running = call!(c, &token, get_deployment_settings, Empty {})
        .runtime
        .unwrap();
    assert!(running.tls_enabled);
    assert!(!running.overrides_disabled);
    assert_eq!(running.applied.as_ref(), Some(&desired));
    let bound = running.active.unwrap();
    assert_eq!(bound.tls_profile, desired.tls_profile);
    assert_eq!(bound.grpc_port, desired.grpc_port);
    drop(server);

    fs::remove_file(profile.join("key.pem")).unwrap();
    let mut rescue = command(root);
    rescue.env("OPENGIT_IGNORE_NETWORK_OVERRIDES", "1");
    let (server, mut c, _) = spawn_server(&data, rescue).await;
    let snapshot = call!(c, &token, get_deployment_settings, Empty {});
    assert_eq!(snapshot.network, Some(desired));
    let runtime = snapshot.runtime.unwrap();
    assert!(runtime.overrides_disabled && !runtime.tls_enabled);
    assert!(runtime.tls_profiles.is_empty());
    assert_eq!(runtime.applied, Some(DeploymentNetwork::default()));
    call!(
        c,
        &token,
        update_deployment_settings,
        patch(snapshot.revision, DeploymentNetwork::default())
    );
    drop(server);
    let (_server, mut c, _) = spawn_server(&data, command(root)).await;
    let cleared = call!(c, &token, get_deployment_settings, Empty {});
    assert_eq!(cleared.revision, 2);
    assert_eq!(cleared.network, Some(DeploymentNetwork::default()));
    let runtime = cleared.runtime.unwrap();
    assert!(!runtime.overrides_disabled && !runtime.tls_enabled);
    assert_eq!(runtime.applied, cleared.network);
}
