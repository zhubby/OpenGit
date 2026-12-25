// [INPUT]: 当前实例的进程密钥、搜索类型、查询与授权范围摘要、结果位置和符号顺序摘要
// [OUTPUT]: 15 分钟有效的签名游标，验证成功后返回分页位置与可选顺序摘要
// [POS]: 代码、统一资源和符号搜索共用签发与校验逻辑，按检索类型隔离游标
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use ring::hmac;

const TTL_SECONDS: i64 = 15 * 60;

#[derive(Clone, Copy)]
pub(super) enum SearchCursor {
    Code,
    Resources,
    Symbols,
}

impl SearchCursor {
    fn version(self) -> &'static str {
        match self {
            Self::Code => "c3",
            Self::Resources => "r3",
            Self::Symbols => "s1",
        }
    }

    pub(super) fn issue(
        self,
        key: &hmac::Key,
        fingerprint: &str,
        offset: usize,
        prefix: &str,
    ) -> String {
        let expiry = now() + TTL_SECONDS;
        let body = format!(
            "{}.{fingerprint}.{offset}.{prefix}.{expiry}",
            self.version()
        );
        let tag = hmac::sign(key, body.as_bytes());
        format!("{body}.{}", hex::encode(tag.as_ref()))
    }

    pub(super) fn resume<'a>(
        self,
        key: &hmac::Key,
        fingerprint: &str,
        value: &'a str,
    ) -> R<(usize, &'a str)> {
        self.resume_at(key, fingerprint, value, now())
    }

    fn resume_at<'a>(
        self,
        key: &hmac::Key,
        fingerprint: &str,
        value: &'a str,
        timestamp: i64,
    ) -> R<(usize, &'a str)> {
        if value.is_empty() {
            return Ok((0, ""));
        }
        let invalid = || bad("invalid search cursor");
        let (body, tag) = value.rsplit_once('.').ok_or_else(invalid)?;
        ensure!(tag.len() == 64, invalid());
        hmac::verify(
            key,
            body.as_bytes(),
            &hex::decode(tag).map_err(|_| invalid())?,
        )
        .map_err(|_| invalid())?;
        let mut parts = body.split('.');
        ensure!(parts.next() == Some(self.version()), invalid());
        ensure!(parts.next() == Some(fingerprint), stale());
        let offset = parts
            .next()
            .ok_or_else(invalid)?
            .parse::<usize>()
            .map_err(|_| invalid())?;
        let prefix = parts.next().ok_or_else(invalid)?;
        let expiry = parts
            .next()
            .ok_or_else(invalid)?
            .parse::<i64>()
            .map_err(|_| invalid())?;
        ensure!(parts.next().is_none(), invalid());
        ensure!(expiry > timestamp, stale());
        Ok((offset, prefix))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_positions_expire_and_are_isolated_per_rpc_and_process() -> R<()> {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &[1; 32]);
        let other = hmac::Key::new(hmac::HMAC_SHA256, &[2; 32]);
        for kind in [
            SearchCursor::Code,
            SearchCursor::Resources,
            SearchCursor::Symbols,
        ] {
            let value = kind.issue(&key, "scope", 17, "");
            assert_eq!(kind.resume(&key, "scope", &value)?, (17, ""));
            let expiry = value.split('.').nth(4).unwrap().parse::<i64>()?;
            assert!(kind.resume_at(&key, "scope", &value, expiry - 1).is_ok());
            assert_eq!(
                status(kind.resume_at(&key, "scope", &value, expiry).unwrap_err()).code(),
                tonic::Code::Aborted
            );
            assert!(kind.resume(&other, "scope", &value).is_err());
            assert!(kind.resume(&key, "other", &value).is_err());
            assert!(
                kind.resume(&key, "scope", &value.replace(".17.", ".18."))
                    .is_err()
            );
            assert!(kind.resume(&key, "scope", "v2.scope.17").is_err());
        }
        let value = SearchCursor::Code.issue(&key, "scope", 17, "");
        assert!(
            SearchCursor::Resources
                .resume(&key, "scope", &value)
                .is_err()
        );
        assert!(SearchCursor::Symbols.resume(&key, "scope", &value).is_err());
        Ok(())
    }
}
