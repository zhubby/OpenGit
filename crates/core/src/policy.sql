-- [INPUT]: 仓库、用户 SSH 公钥
-- [OUTPUT]: 仓库引用规则、SSH 身份范围和时效
-- [POS]: 公钥指纹全局唯一，撤销基表记录会删除密钥策略
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE ref_rules(
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(repo,pattern)
);
CREATE TABLE ssh_policy(
    id TEXT PRIMARY KEY REFERENCES ssh_keys(id) ON DELETE CASCADE,
    repo TEXT NOT NULL,
    writable BIGINT NOT NULL CHECK (writable IN (0,1)),
    expires BIGINT NOT NULL,
    last_used BIGINT NOT NULL
);
CREATE INDEX ssh_policy_repo ON ssh_policy(repo);
INSERT INTO ssh_policy SELECT id,'',1,0,0 FROM ssh_keys;
