-- [INPUT]: 可见仓库的提交 revision 和规范化搜索文档
-- [OUTPUT]: 可恢复的索引 revision 状态、文档内容和增量构建游标
-- [POS]: 追加迁移。worker 以仓库和 revision 为边界幂等写入，查询始终复核权限
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE search_index_revisions(
    repo TEXT PRIMARY KEY REFERENCES repos ON DELETE CASCADE,
    revision TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','building','ready','failed')),
    indexed_at BIGINT NOT NULL DEFAULT 0,
    updated BIGINT NOT NULL,
    error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX search_index_revisions_state ON search_index_revisions(state,updated,repo);

CREATE TABLE search_documents(
    repo TEXT NOT NULL REFERENCES repos ON DELETE CASCADE,
    revision TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('repository','code','issue','merge_request','release')),
    path TEXT NOT NULL DEFAULT '',
    number BIGINT NOT NULL DEFAULT 0,
    oid TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    updated BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY(repo,revision,kind,path,number,oid)
);
CREATE INDEX search_documents_lookup ON search_documents(kind,repo,revision,updated,path,number);
