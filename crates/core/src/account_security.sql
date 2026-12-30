-- [INPUT]: 账号邮箱、一次性验证或密码找回动作
-- [OUTPUT]: 摘要化动作、加密待投递令牌和独立账号邮件队列
-- [POS]: 格式 32，账号安全邮件与通知邮箱队列隔离
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

ALTER TABLE account_emails ADD COLUMN verified BOOLEAN NOT NULL DEFAULT TRUE;
CREATE TABLE account_email_actions(
    digest TEXT PRIMARY KEY,
    login TEXT NOT NULL REFERENCES principals(name) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('verify','reset')),
    email TEXT NOT NULL,
    sealed TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    attempts BIGINT NOT NULL DEFAULT 0,
    consumed_at BIGINT NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL
);
CREATE INDEX account_email_actions_login ON account_email_actions(login,kind,created_at);
CREATE TABLE account_email_deliveries(
    digest TEXT PRIMARY KEY REFERENCES account_email_actions(digest) ON DELETE CASCADE,
    retry_at BIGINT NOT NULL,
    attempts BIGINT NOT NULL DEFAULT 0,
    lease TEXT NOT NULL DEFAULT ''
);
CREATE INDEX account_email_due ON account_email_deliveries(retry_at);
