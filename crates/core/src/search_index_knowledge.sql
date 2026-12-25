-- [INPUT]: 格式 24 的持久搜索文档表
-- [OUTPUT]: 允许 Wiki 与共享代码片段文档的格式 25 搜索文档表
-- [POS]: 追加迁移，保留已有索引文档并扩展 kind 约束
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

DROP INDEX IF EXISTS search_documents_lookup;
ALTER TABLE search_documents RENAME TO search_documents_legacy;

CREATE TABLE search_documents(
    repo TEXT NOT NULL REFERENCES repos ON DELETE CASCADE,
    revision TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('repository','code','issue','merge_request','release','wiki','snippet')),
    path TEXT NOT NULL DEFAULT '',
    number BIGINT NOT NULL DEFAULT 0,
    oid TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    updated BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT search_documents_v25_pk PRIMARY KEY(repo,revision,kind,path,number,oid)
);

INSERT INTO search_documents(repo,revision,kind,path,number,oid,title,summary,content,updated)
SELECT repo,revision,kind,path,number,oid,title,summary,content,updated
FROM search_documents_legacy;

DROP TABLE search_documents_legacy;
CREATE INDEX search_documents_lookup ON search_documents(kind,repo,revision,updated,path,number);
