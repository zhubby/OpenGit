-- [INPUT]: 版本 1 的身份和仓库
-- [OUTPUT]: 协作、发布和通知
-- [POS]: 仓库删除级联清理业务数据，事件保留
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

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
PRAGMA user_version=2;
