-- [INPUT]: 空数据目录
-- [OUTPUT]: 实例、身份、仓库、授权与事件
-- [POS]: 基础版本使用独立命名空间和不可变仓库 ID
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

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
PRAGMA user_version=1;
