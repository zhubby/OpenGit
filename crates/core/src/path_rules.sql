-- [INPUT]: 仓库、路径模式、主体和读写效果
-- [OUTPUT]: 追加式路径授权规则
-- [POS]: 代码读取和 Git 写入共享的细粒度授权存储
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE path_rules(
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,
    subject TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('read','write')),
    effect TEXT NOT NULL CHECK(effect IN ('allow','deny')),
    priority BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY(repo,pattern,subject,action,effect)
);
CREATE INDEX path_rules_repo ON path_rules(repo,priority,pattern);
