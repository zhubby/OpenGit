-- [INPUT]: 版本 2 的用户表
-- [OUTPUT]: 用户 SSH 公钥与唯一指纹
-- [POS]: 撤销再添加同一把公钥时生成新会话身份
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE ssh_keys (
    id TEXT PRIMARY KEY,
    login TEXT NOT NULL REFERENCES principals(name) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    public_key TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE INDEX ssh_keys_login ON ssh_keys(login);
PRAGMA user_version=3;
