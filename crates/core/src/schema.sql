-- [INPUT]: 新实例的空 SQLite 数据库
-- [OUTPUT]: OpenGit 格式标识、身份、仓库、协作、发布、审计和 SSH 公钥表
-- [POS]: store.rs 在首次激活前以单个事务创建全部结构
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

PRAGMA application_id = 0x4F474954;
PRAGMA user_version = 1;

CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE principals(name TEXT PRIMARY KEY,kind TEXT NOT NULL,display TEXT DEFAULT '',admin INTEGER DEFAULT 0,disabled INTEGER DEFAULT 0);
CREATE TABLE invitations(login TEXT PRIMARY KEY,digest TEXT UNIQUE,expires INTEGER);
CREATE TABLE tokens(id TEXT PRIMARY KEY,digest TEXT UNIQUE,login TEXT REFERENCES principals,repo TEXT NOT NULL,role INTEGER,expires INTEGER,service INTEGER,name TEXT,last_used INTEGER DEFAULT 0);
CREATE TABLE members(org TEXT REFERENCES principals,login TEXT REFERENCES principals,team TEXT,role TEXT,PRIMARY KEY(org,login,team));
CREATE TABLE repos(id TEXT PRIMARY KEY,owner TEXT REFERENCES principals,name TEXT,body TEXT NOT NULL,UNIQUE(owner,name));
CREATE TABLE paths(path TEXT PRIMARY KEY,id TEXT NOT NULL);
CREATE TABLE grants(repo TEXT REFERENCES repos ON DELETE CASCADE,login TEXT,team TEXT,role INTEGER CHECK(role BETWEEN 1 AND 5),PRIMARY KEY(repo,login,team));
CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT,repo TEXT,actor TEXT,action TEXT,detail TEXT,number INTEGER,created INTEGER);
CREATE INDEX event_repo ON events(repo,id);
CREATE TABLE requests(actor TEXT,method TEXT,key TEXT,digest TEXT,repo TEXT,result BLOB,PRIMARY KEY(actor,method,key));

CREATE TABLE items(repo TEXT REFERENCES repos ON DELETE CASCADE,number INTEGER,body TEXT,PRIMARY KEY(repo,number));
CREATE VIRTUAL TABLE search USING fts5(repo UNINDEXED,number UNINDEXED,content,tokenize='trigram');
CREATE TRIGGER item_remove AFTER DELETE ON items BEGIN DELETE FROM search WHERE repo=old.repo AND number=old.number; END;
CREATE TABLE metadata(repo TEXT REFERENCES repos ON DELETE CASCADE,kind TEXT,name TEXT,body TEXT,PRIMARY KEY(repo,kind,name));
CREATE TABLE comments(id INTEGER PRIMARY KEY AUTOINCREMENT,repo TEXT REFERENCES repos ON DELETE CASCADE,number INTEGER,body TEXT);
CREATE INDEX thread ON comments(repo,number,id);
CREATE TABLE reviews(repo TEXT,number INTEGER,body TEXT,FOREIGN KEY(repo,number) REFERENCES items ON DELETE CASCADE);
CREATE TABLE checks(repo TEXT REFERENCES repos ON DELETE CASCADE,oid TEXT,issuer TEXT,name TEXT,body TEXT,PRIMARY KEY(repo,oid,issuer,name));
CREATE TABLE releases(repo TEXT REFERENCES repos ON DELETE CASCADE,tag TEXT,body TEXT,PRIMARY KEY(repo,tag));
CREATE TABLE assets(id TEXT PRIMARY KEY,repo TEXT,tag TEXT,name TEXT,body TEXT,UNIQUE(repo,tag,name),FOREIGN KEY(repo,tag) REFERENCES releases ON DELETE CASCADE);
CREATE TABLE prefs(repo TEXT REFERENCES repos ON DELETE CASCADE,login TEXT,star INTEGER,watch INTEGER,mute INTEGER,PRIMARY KEY(repo,login));
CREATE TABLE inbox(login TEXT,event INTEGER REFERENCES events ON DELETE CASCADE,seen INTEGER DEFAULT 0,PRIMARY KEY(login,event));

CREATE TABLE ssh_keys (
    id TEXT PRIMARY KEY,
    login TEXT NOT NULL REFERENCES principals(name) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    public_key TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE INDEX ssh_keys_login ON ssh_keys(login);
