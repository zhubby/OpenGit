-- [INPUT]: 已有组织身份
-- [OUTPUT]: 组织级邮件通知开关
-- [POS]: 格式 22 的追加迁移，默认开启以保持现有组织的投递行为
-- [PROTOCOL]: Update this header, then check AGENTS.md

CREATE TABLE org_notification_settings(
    org TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    email_enabled BOOLEAN NOT NULL DEFAULT true
);
