-- [INPUT]: 格式 16 的路径规则表
-- [OUTPUT]: 允许同一路径、主体和动作同时保存 allow 与 deny
-- [POS]: 显式拒绝优先级依赖的持久化约束
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE path_rules_new(
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,
    subject TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('read','write')),
    effect TEXT NOT NULL CHECK(effect IN ('allow','deny')),
    priority BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY(repo,pattern,subject,action,effect)
);
INSERT INTO path_rules_new(repo,pattern,subject,action,effect,priority)
    SELECT repo,pattern,subject,action,effect,priority FROM path_rules;
DROP TABLE path_rules;
ALTER TABLE path_rules_new RENAME TO path_rules;
CREATE INDEX path_rules_repo ON path_rules(repo,priority,pattern);
