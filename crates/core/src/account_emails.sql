-- [INPUT]: 独立用户身份和程序规范化后的唯一邮箱
-- [OUTPUT]: 账号邮箱与迁移占位标记，不复用邮件通知偏好
-- [POS]: 格式 29，SQLite 和 PostgreSQL 共用，已有用户由同一迁移事务补齐
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE account_emails(
    login TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    email TEXT NOT NULL UNIQUE CHECK(length(email) BETWEEN 3 AND 254 AND email=lower(email)),
    placeholder BOOLEAN NOT NULL DEFAULT FALSE
);
