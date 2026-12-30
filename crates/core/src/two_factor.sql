-- [INPUT]: 本地 TOTP 账号状态、挑战、恢复码
-- [OUTPUT]: 加密的 TOTP 密钥、短期登录挑战与一次性恢复码
-- [POS]: 1.15 账号安全追加迁移，密钥由卷内实例密钥保护
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE two_factor_methods(
    login TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    secret TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    setup_expires BIGINT NOT NULL DEFAULT 0,
    last_step BIGINT NOT NULL DEFAULT -1,
    version BIGINT NOT NULL DEFAULT 1
);
CREATE TABLE two_factor_recovery_codes(
    login TEXT NOT NULL REFERENCES principals(name) ON DELETE CASCADE,
    digest TEXT PRIMARY KEY,
    used_at BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX two_factor_recovery_login ON two_factor_recovery_codes(login);
CREATE TABLE two_factor_challenges(
    digest TEXT PRIMARY KEY,
    login TEXT NOT NULL REFERENCES principals(name) ON DELETE CASCADE,
    issued_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    attempts BIGINT NOT NULL DEFAULT 0,
    used_at BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX two_factor_challenge_expiry ON two_factor_challenges(expires_at);
