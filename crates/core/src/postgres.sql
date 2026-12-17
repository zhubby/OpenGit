-- [INPUT]: PostgreSQL 空数据库
-- [OUTPUT]: OpenGit 元数据基线与稳定分页序号
-- [POS]: 仅由迁移链在独占事务内装载
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE principals(name TEXT PRIMARY KEY,kind TEXT NOT NULL,display TEXT DEFAULT '',admin BOOLEAN DEFAULT false,disabled BOOLEAN DEFAULT false);
CREATE TABLE invitations(login TEXT PRIMARY KEY,digest TEXT UNIQUE,expires BIGINT);
CREATE TABLE tokens(id TEXT PRIMARY KEY,digest TEXT UNIQUE,login TEXT REFERENCES principals,repo TEXT NOT NULL,role BIGINT,expires BIGINT,service BOOLEAN,name TEXT,last_used BIGINT DEFAULT 0);
CREATE TABLE members(org TEXT REFERENCES principals,login TEXT REFERENCES principals,team TEXT,role TEXT,PRIMARY KEY(org,login,team));
CREATE TABLE repos(rowid BIGSERIAL UNIQUE,id TEXT PRIMARY KEY,owner TEXT REFERENCES principals,name TEXT,body TEXT NOT NULL,UNIQUE(owner,name));
CREATE TABLE paths(path TEXT PRIMARY KEY,id TEXT NOT NULL);
CREATE TABLE grants(repo TEXT REFERENCES repos ON DELETE CASCADE,login TEXT,team TEXT,role BIGINT CHECK(role BETWEEN 1 AND 5),PRIMARY KEY(repo,login,team));
CREATE TABLE events(id BIGSERIAL PRIMARY KEY,repo TEXT,actor TEXT,action TEXT,detail TEXT,number BIGINT,created BIGINT);
CREATE INDEX event_repo ON events(repo,id);
CREATE TABLE requests(actor TEXT,method TEXT,key TEXT,digest TEXT,repo TEXT,result BYTEA,PRIMARY KEY(actor,method,key));

CREATE TABLE items(rowid BIGSERIAL UNIQUE,repo TEXT REFERENCES repos ON DELETE CASCADE,number BIGINT,body TEXT,PRIMARY KEY(repo,number));
CREATE TABLE search(repo TEXT,number BIGINT,content TEXT, PRIMARY KEY(repo,number),FOREIGN KEY(repo,number) REFERENCES items ON DELETE CASCADE);
CREATE TABLE metadata(rowid BIGSERIAL UNIQUE,repo TEXT REFERENCES repos ON DELETE CASCADE,kind TEXT,name TEXT,body TEXT,PRIMARY KEY(repo,kind,name));
CREATE TABLE comments(rowid BIGSERIAL UNIQUE,id BIGSERIAL PRIMARY KEY,repo TEXT REFERENCES repos ON DELETE CASCADE,number BIGINT,body TEXT);
CREATE INDEX thread ON comments(repo,number,id);
CREATE TABLE reviews(rowid BIGSERIAL UNIQUE,repo TEXT,number BIGINT,body TEXT,FOREIGN KEY(repo,number) REFERENCES items ON DELETE CASCADE);
CREATE TABLE checks(rowid BIGSERIAL UNIQUE,repo TEXT REFERENCES repos ON DELETE CASCADE,oid TEXT,issuer TEXT,name TEXT,body TEXT,PRIMARY KEY(repo,oid,issuer,name));
CREATE TABLE releases(rowid BIGSERIAL UNIQUE,repo TEXT REFERENCES repos ON DELETE CASCADE,tag TEXT,body TEXT,PRIMARY KEY(repo,tag));
CREATE TABLE assets(rowid BIGSERIAL UNIQUE,id TEXT PRIMARY KEY,repo TEXT,tag TEXT,name TEXT,body TEXT,UNIQUE(repo,tag,name),FOREIGN KEY(repo,tag) REFERENCES releases ON DELETE CASCADE);
CREATE TABLE prefs(repo TEXT REFERENCES repos ON DELETE CASCADE,login TEXT,star BOOLEAN,watch BOOLEAN,mute BOOLEAN,PRIMARY KEY(repo,login));
CREATE TABLE inbox(login TEXT,event BIGINT REFERENCES events ON DELETE CASCADE,seen BOOLEAN DEFAULT false,PRIMARY KEY(login,event));

CREATE TABLE ssh_keys (
    id TEXT PRIMARY KEY,
    login TEXT NOT NULL REFERENCES principals(name) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    public_key TEXT NOT NULL,
    created BIGINT NOT NULL
);
CREATE INDEX ssh_keys_login ON ssh_keys(login);
