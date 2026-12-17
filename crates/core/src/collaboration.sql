-- [INPUT]: 两种元数据库的仓库、工作项和凭证
-- [OUTPUT]: 派生仓库、合并队列、回收站、协作链接和令牌范围
-- [POS]: 同一事务中复核仓库可见性与撤权
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE forks(repo TEXT PRIMARY KEY REFERENCES repos ON DELETE CASCADE,upstream TEXT NOT NULL REFERENCES repos);
CREATE TABLE merge_queue(repo TEXT,number BIGINT,token TEXT NOT NULL,method TEXT NOT NULL,head TEXT NOT NULL,created BIGINT NOT NULL,PRIMARY KEY(repo,number),FOREIGN KEY(repo,number) REFERENCES items ON DELETE CASCADE);
CREATE TABLE recycle(repo TEXT REFERENCES repos ON DELETE CASCADE,name TEXT,oid TEXT,expires BIGINT NOT NULL,PRIMARY KEY(repo,name,oid));
CREATE TABLE issue_links(repo TEXT,number BIGINT,relation TEXT,target TEXT,other BIGINT,PRIMARY KEY(repo,number,relation,target,other),FOREIGN KEY(repo,number) REFERENCES items ON DELETE CASCADE,FOREIGN KEY(target,other) REFERENCES items ON DELETE CASCADE);
CREATE TABLE assignees(repo TEXT,number BIGINT,login TEXT REFERENCES principals,PRIMARY KEY(repo,number,login),FOREIGN KEY(repo,number) REFERENCES items ON DELETE CASCADE);
CREATE TABLE token_scopes(id TEXT PRIMARY KEY REFERENCES tokens ON DELETE CASCADE,scopes TEXT NOT NULL);
CREATE TABLE nested_teams(org TEXT REFERENCES principals,parent TEXT,child TEXT,PRIMARY KEY(org,parent,child));
CREATE TABLE org_defaults(org TEXT PRIMARY KEY REFERENCES principals,role BIGINT);
CREATE TABLE audit_log(id TEXT PRIMARY KEY,actor TEXT,action TEXT,repo TEXT,created BIGINT);
CREATE INDEX audit_time ON audit_log(created);
