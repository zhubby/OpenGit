-- [INPUT]: 格式 35 的仓库委托及其历史签发凭据
-- [OUTPUT]: 格式 36 的站点身份、独立项目授权和短期用户凭据
-- [POS]: 不转换任何旧绑定，保留原生账号、仓库、原生授权和审计
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

DELETE FROM tokens WHERE substr(id,1,7)='mapped:' OR id IN
    (SELECT id FROM token_scopes WHERE ',' || scopes || ',' LIKE '%,identity:delegate,%');
DROP INDEX mapped_token_expiry;
DROP TABLE mapped_tokens;
DROP TABLE mapped_users;
DROP TABLE provisioned_users;

CREATE TABLE site_integrations(id TEXT PRIMARY KEY);
CREATE TABLE site_user_mappings(
    id TEXT PRIMARY KEY,
    integration_id TEXT NOT NULL REFERENCES site_integrations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    login TEXT NOT NULL REFERENCES principals(name),
    match_type TEXT NOT NULL,
    UNIQUE(integration_id,user_id),
    UNIQUE(integration_id,login)
);
-- 保留自动开户证据，解除后同一平台用户可以复用账号。
CREATE TABLE site_accounts(
    integration_id TEXT NOT NULL REFERENCES site_integrations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    login TEXT NOT NULL UNIQUE REFERENCES principals(name),
    PRIMARY KEY(integration_id,user_id)
);
-- 平台创建的仓库可被原站点发现和分配成员。转移后移除此记录。
CREATE TABLE site_projects(
    repo TEXT PRIMARY KEY REFERENCES repos(id) ON DELETE CASCADE,
    integration_id TEXT NOT NULL REFERENCES site_integrations(id) ON DELETE CASCADE
);
CREATE TABLE site_project_members(
    mapping TEXT NOT NULL REFERENCES site_user_mappings(id) ON DELETE CASCADE,
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    role BIGINT NOT NULL CHECK(role BETWEEN 1 AND 5),
    PRIMARY KEY(mapping,repo)
);
CREATE INDEX site_members_repo ON site_project_members(repo);
CREATE INDEX site_mapping_login ON site_user_mappings(login);
CREATE TABLE site_user_tokens(
    id TEXT PRIMARY KEY REFERENCES tokens(id) ON DELETE CASCADE,
    issuer_token TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
    mapping TEXT NOT NULL REFERENCES site_user_mappings(id) ON DELETE CASCADE,
    owner TEXT NOT NULL
);
CREATE INDEX site_tokens_issuer ON site_user_tokens(issuer_token);
CREATE INDEX site_tokens_mapping ON site_user_tokens(mapping);
CREATE INDEX site_token_expiry ON tokens(expires) WHERE substr(id,1,5)='site:';
