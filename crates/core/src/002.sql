-- [INPUT]: OpenGit 格式 1 的账号、仓库和工作项
-- [OUTPUT]: 迁移校验记录、评审版本和重点查询索引
-- [POS]: 两种引擎共用的第二版结构
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE schema_migrations(version BIGINT PRIMARY KEY,checksum TEXT NOT NULL,applied BIGINT NOT NULL);
CREATE TABLE mr_versions(repo TEXT,number BIGINT,version BIGINT,head TEXT NOT NULL,base TEXT NOT NULL,ancestor TEXT NOT NULL,PRIMARY KEY(repo,number,version),FOREIGN KEY(repo,number) REFERENCES items ON DELETE CASCADE);
CREATE INDEX reviews_item ON reviews(repo,number);
CREATE INDEX members_login ON members(login,org);
CREATE INDEX tokens_repository ON tokens(repo);
CREATE INDEX paths_repo ON paths(id);
