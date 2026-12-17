// [INPUT]: SSH 主机密钥和经签名验证的用户公钥
// [OUTPUT]: git 用户的 upload-pack 与 receive-pack 会话
// [POS]: 只解析固定命令和仓库名，不执行 shell 或转发端口
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use opengit_core::{Access, App, Protocol, pack, repository_path};
use russh::{
    Channel, ChannelId,
    server::{self, Msg, Server as _, Session, VerifiedPublicKey},
};
use ssh_key::{Algorithm, HashAlg, LineEnding, PrivateKey};
use std::{io::Write, net::SocketAddr, sync::Arc, time::Duration};
use tokio::{io::AsyncWriteExt, net::TcpListener};

pub fn host_key(app: &App) -> anyhow::Result<PrivateKey> {
    let path = app.root.join("ssh_host_ed25519_key");
    if !path.try_exists()? {
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&*app.root)?;
        tmp.write_all(key.to_openssh(LineEnding::LF)?.as_bytes())?;
        tmp.as_file().sync_all()?;
        tmp.persist_noclobber(&path)?;
    }
    Ok(PrivateKey::read_openssh_file(path)?)
}

pub async fn serve(listener: TcpListener, app: App, key: PrivateKey) -> anyhow::Result<()> {
    let config = server::Config {
        keys: vec![key],
        inactivity_timeout: Some(Duration::from_secs(120)),
        auth_rejection_time: Duration::from_millis(500),
        ..Default::default()
    };
    let mut git = GitServer(app);
    git.run_on_socket(Arc::new(config), &listener).await?;
    Ok(())
}
struct GitServer(App);
struct Client {
    peer: Option<SocketAddr>,
    app: App,
    access: Option<Access>,
    v2: bool,
    channel: Option<Channel<Msg>>,
}
impl server::Server for GitServer {
    type Handler = Client;
    fn new_client(&mut self, peer: Option<SocketAddr>) -> Client {
        Client {
            peer,
            app: self.0.clone(),
            access: None,
            channel: None,
            v2: false,
        }
    }
}

fn parse_command(data: &[u8]) -> Option<(String, bool)> {
    let (cmd, arg) = std::str::from_utf8(data).ok()?.split_once(' ')?;
    let push = match cmd {
        "git-receive-pack" => true,
        "git-upload-pack" => false,
        _ => return None,
    };
    let path = arg.strip_prefix('\'')?.strip_suffix('\'')?;
    Some((repository_path(path)?, push))
}

impl server::Handler for Client {
    type Error = russh::Error;
    async fn auth_publickey(
        &mut self,
        user: &str,
        key: VerifiedPublicKey<'_>,
    ) -> Result<server::Auth, Self::Error> {
        if user != "git" || self.peer.is_some_and(|p| !self.app.allow_peer(p.ip())) {
            return Ok(server::Auth::reject());
        }
        let fingerprint = key.public_key.fingerprint(HashAlg::Sha256).to_string();
        self.access = Access::verified_key(&self.app, fingerprint).await.ok();
        Ok(if self.access.is_some() {
            server::Auth::Accept
        } else {
            server::Auth::reject()
        })
    }
    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: server::ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        if self.channel.is_none() && self.access.is_some() {
            self.channel = Some(channel);
            reply.accept().await;
        }
        Ok(())
    }
    async fn shell_request(
        &mut self,
        id: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_failure(id)?;
        session.close(id)
    }
    async fn subsystem_request(
        &mut self,
        id: ChannelId,
        _: &str,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_failure(id)?;
        session.close(id)
    }
    async fn env_request(
        &mut self,
        id: ChannelId,
        name: &str,
        value: &str,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if name == "GIT_PROTOCOL" && value == "version=2" {
            self.v2 = true;
            session.channel_success(id)
        } else {
            session.channel_failure(id)
        }
    }
    async fn exec_request(
        &mut self,
        id: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let (Some((repo, push)), Some(access), Some(channel)) =
            (parse_command(data), self.access.take(), self.channel.take())
        else {
            session.channel_failure(id)?;
            return session.close(id);
        };
        if channel.id() != id {
            return session.close(id);
        }
        let (input, mut writer) = tokio::io::split(channel.into_stream());
        let Ok(output) = pack(
            &self.app,
            access,
            repo,
            push,
            if self.v2 && !push {
                Protocol::SshV2
            } else {
                Protocol::Ssh
            },
            input,
        )
        .await
        else {
            session.channel_failure(id)?;
            return session.close(id);
        };
        let handle = session.handle();
        session.channel_success(id)?;
        tokio::spawn(async move {
            let mut status = 0;
            let mut output = output.into_inner();
            while let Some(frame) = output.recv().await {
                let Ok(frame) = frame else {
                    status = 1;
                    break;
                };
                if writer.write_all(&frame.data).await.is_err() {
                    return;
                }
            }
            let _ = handle.exit_status_request(id, status).await;
            let _ = handle.eof(id).await;
            let _ = handle.close(id).await;
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::parse_command;

    #[test]
    fn only_git_commands_and_repository_names() {
        for arg in [
            "git-upload-pack 'alice/demo.git'",
            "git-upload-pack '/alice/demo.git'",
        ] {
            assert_eq!(
                parse_command(arg.as_bytes()),
                Some(("alice/demo".to_owned(), false))
            );
        }
        for arg in [
            "sh",
            "git-upload-pack '../demo.git'",
            "git-receive-pack '/alice/x/y'",
            "git-upload-pack 'alice/demo.git' extra",
            "ls 'alice/demo'",
        ] {
            assert!(parse_command(arg.as_bytes()).is_none());
        }
    }
}
