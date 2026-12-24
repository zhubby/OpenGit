-- [INPUT]: 已有个人身份、站内通知与实例邮件配置
-- [OUTPUT]: 账号头像、收件地址与验证状态、系统发信配置和独立邮件投递队列
-- [POS]: 格式 21 的追加迁移，SQLite 与 PostgreSQL 共用。事件 0 仅用于地址验证
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE mail_settings(
    id BIGINT PRIMARY KEY CHECK(id=1),
    enabled BOOLEAN NOT NULL,
    host TEXT NOT NULL,
    port BIGINT NOT NULL,
    security TEXT NOT NULL,
    username TEXT NOT NULL,
    sender TEXT NOT NULL,
    sealed TEXT NOT NULL
);
CREATE TABLE email_preferences(
    login TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    email TEXT NOT NULL,
    enabled BOOLEAN NOT NULL,
    verified BOOLEAN NOT NULL,
    challenge TEXT NOT NULL DEFAULT '',
    sent_at BIGINT NOT NULL DEFAULT 0,
    failures BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE mail_deliveries(
    login TEXT NOT NULL REFERENCES email_preferences(login) ON DELETE CASCADE,
    event BIGINT NOT NULL,
    retry_at BIGINT NOT NULL,
    attempts BIGINT NOT NULL DEFAULT 0,
    lease TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(login,event)
);
CREATE INDEX mail_due ON mail_deliveries(retry_at,event,login);
CREATE INDEX inbox_event_login ON inbox(event,login);
CREATE TABLE user_avatars(
    login TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    seed TEXT NOT NULL
);
