-- [INPUT]: 已有用户身份
-- [OUTPUT]: 独立盐、PBKDF2 参数和密码摘要，不保存密码明文
-- [POS]: 追加迁移，凭据随用户删除，整库备份保留
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE passwords(
    login TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    salt TEXT NOT NULL,
    digest TEXT NOT NULL,
    rounds BIGINT NOT NULL,
    updated BIGINT NOT NULL
);
