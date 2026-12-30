-- [INPUT]: 格式 34 数据库中的历史片段表和持久搜索索引
-- [OUTPUT]: 不再包含片段数据或片段索引类型的格式 35 数据库
-- [POS]: 追加迁移，仅清理已下线的片段兼容结构，不修改已发布迁移
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

DROP TABLE IF EXISTS snippet_versions;
DROP TABLE IF EXISTS snippets;

-- 格式 25 曾把 snippet 放进约束。SQLite 和 PostgreSQL 都需要重建表，
-- 以便未来写入从数据库约束层彻底拒绝已下线类型。
DROP INDEX IF EXISTS search_documents_lookup;
DROP INDEX IF EXISTS search_documents_blob;
ALTER TABLE search_documents RENAME TO search_documents_legacy;

CREATE TABLE search_documents(
    repo TEXT NOT NULL REFERENCES repos ON DELETE CASCADE,
    revision TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('repository','code','issue','merge_request','release','wiki')),
    path TEXT NOT NULL DEFAULT '',
    number BIGINT NOT NULL DEFAULT 0,
    oid TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    updated BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT search_documents_v35_pk PRIMARY KEY(repo,revision,kind,path,number,oid)
);

INSERT INTO search_documents(repo,revision,kind,path,number,oid,title,summary,content,updated)
SELECT repo,revision,kind,path,number,oid,title,summary,content,updated
FROM search_documents_legacy
WHERE kind <> 'snippet';

DROP TABLE search_documents_legacy;
CREATE INDEX search_documents_lookup ON search_documents(kind,repo,revision,updated,path,number);
CREATE INDEX search_documents_blob ON search_documents(repo,revision,oid) WHERE kind='code';
