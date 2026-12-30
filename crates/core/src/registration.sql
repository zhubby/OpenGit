-- [INPUT]: 账号注册策略
-- [OUTPUT]: 实例级公开注册模式和版本
-- [POS]: 1.15 账号安全追加迁移，SQLite 与 PostgreSQL 共用
-- [PROTOCOL]: Update this header, then check AGENTS.md

CREATE TABLE registration_settings(
    id BIGINT PRIMARY KEY CHECK(id=1),
    mode TEXT NOT NULL CHECK(mode IN ('closed','invite_only','verified_email','open')),
    require_email_verify BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at BIGINT NOT NULL,
    updated_by TEXT NOT NULL,
    version BIGINT NOT NULL DEFAULT 1
);
INSERT INTO registration_settings(id,mode,require_email_verify,updated_at,updated_by,version)
VALUES(1,'open',FALSE,0,'system',1);
