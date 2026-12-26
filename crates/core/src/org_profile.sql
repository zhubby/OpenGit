-- [INPUT]: 已有组织主身份
-- [OUTPUT]: 组织像素图标种子
-- [POS]: 追加迁移，组织详情设置使用
-- [PROTOCOL]: Update this header, then check AGENTS.md

CREATE TABLE organization_profiles(
    name TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    avatar_seed TEXT NOT NULL DEFAULT ''
);

INSERT INTO organization_profiles(name)
SELECT name FROM principals WHERE kind='org';
