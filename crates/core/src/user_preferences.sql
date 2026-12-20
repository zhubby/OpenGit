-- [INPUT]: 已认证的个人账号
-- [OUTPUT]: 账号私有语言偏好，缺记录时由领域层解释为跟随浏览器
-- [POS]: 格式 14 的追加迁移，SQLite 与 PostgreSQL 共用，整库快照保留
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE user_preferences(
    login TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    language TEXT NOT NULL DEFAULT 'auto'
);
