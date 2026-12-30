-- [INPUT]: 明确授权的服务身份、单仓、外部源和用户、原生账号
-- [OUTPUT]: 唯一身份映射、已供给账号和可即时失效的单仓短期授权
-- [POS]: 格式 34，共用原生账号、令牌摘要和权限检查，保留既有协作者
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE mapped_users(
    id TEXT PRIMARY KEY,
    issuer TEXT NOT NULL REFERENCES principals(name),
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    source_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    login TEXT NOT NULL REFERENCES principals(name),
    match_type TEXT NOT NULL,
    UNIQUE(issuer,repo,source_id,user_id),
    UNIQUE(issuer,repo,source_id,login)
);
-- 解除后保留供给证据。相同外部用户重新开通时可复用原账号，但不会接管重名账号。
CREATE TABLE provisioned_users(
    subject TEXT PRIMARY KEY,
    login TEXT NOT NULL UNIQUE REFERENCES principals(name)
);
CREATE TABLE mapped_tokens(
    id TEXT PRIMARY KEY REFERENCES tokens(id) ON DELETE CASCADE,
    issuer_token TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
    mapping TEXT NOT NULL REFERENCES mapped_users(id) ON DELETE CASCADE
);
CREATE INDEX mapped_tokens_issuer ON mapped_tokens(issuer_token);
CREATE INDEX mapped_tokens_mapping ON mapped_tokens(mapping);
CREATE INDEX mapped_token_expiry ON tokens(expires) WHERE substr(id,1,7)='mapped:';
