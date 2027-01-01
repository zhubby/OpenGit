// [INPUT]: 实例私有目录、含对象存储凭据的密钥用途、绑定上下文与明文或密文
// [OUTPUT]: 使用独立卷内密钥的密封与解封，保留既有 Webhook 密文格式
// [POS]: 仅在受信服务端使用，密钥不进入数据库、备份或日志
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use std::io::Write;

pub(crate) fn random<const N: usize>() -> R<[u8; N]> {
    let mut value = [0; N];
    SystemRandom::new()
        .fill(&mut value)
        .map_err(|_| blocked("random source unavailable"))?;
    Ok(value)
}

pub(crate) enum Keys {
    Webhook,
    Mail,
    Totp,
    ObjectStorage,
}

impl Keys {
    fn master(&self, root: &Path, create: bool) -> R<aead::LessSafeKey> {
        let path = root.join(match self {
            Self::Webhook => "webhook.key",
            Self::Mail => "mail.key",
            Self::Totp => "totp.key",
            Self::ObjectStorage => "object-storage.key",
        });
        // 创建只发生在独占写事务内，持久化密钥后才能提交第一条密文。
        if create && !path.try_exists()? {
            let mut file = tempfile::NamedTempFile::new_in(root)?;
            file.write_all(&random::<32>()?)?;
            file.as_file().sync_all()?;
            file.persist_noclobber(&path)?;
            fs::File::open(root)?.sync_all()?;
        }
        let bytes = fs::read(path).map_err(|_| blocked("instance key unavailable"))?;
        let key = aead::UnboundKey::new(&aead::AES_256_GCM, &bytes)
            .map_err(|_| blocked("invalid instance key"))?;
        Ok(aead::LessSafeKey::new(key))
    }

    pub(crate) fn seal(&self, root: &Path, binding: String, mut secret: Vec<u8>) -> R<String> {
        let nonce = random::<12>()?;
        self.master(root, true)?
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(binding),
                &mut secret,
            )
            .map_err(|_| blocked("cannot seal secret"))?;
        Ok(format!("{}{}", hex::encode(nonce), hex::encode(secret)))
    }

    pub(crate) fn open(&self, root: &Path, binding: String, sealed: &str) -> R<Vec<u8>> {
        let invalid = || blocked("replace stored secret");
        let mut bytes = hex::decode(sealed).map_err(|_| invalid())?;
        let (nonce, body) = bytes.split_at_mut_checked(12).ok_or_else(invalid)?;
        let nonce = aead::Nonce::try_assume_unique_for_key(nonce).map_err(|_| invalid())?;
        let secret = self
            .master(root, false)?
            .open_in_place(nonce, aead::Aad::from(binding), body)
            .map_err(|_| invalid())?;
        Ok(secret.to_vec())
    }
}
