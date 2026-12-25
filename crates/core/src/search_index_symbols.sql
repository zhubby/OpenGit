-- [INPUT]: 格式 25 的持久搜索文档表和 Git blob
-- [OUTPUT]: 按仓库与 revision 保存的轻量代码符号声明和构建覆盖状态
-- [POS]: 旧版 ready 仅代表文档就绪。符号在下一次构建完成前回退 Git
-- [PROTOCOL]: Update this header, then check AGENTS.md

ALTER TABLE search_index_revisions ADD COLUMN symbols_ready BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE search_index_revisions ADD COLUMN symbols_partial BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE search_symbols(
    repo TEXT NOT NULL REFERENCES repos ON DELETE CASCADE,
    revision TEXT NOT NULL,
    path TEXT NOT NULL,
    line BIGINT NOT NULL,
    name TEXT NOT NULL,
    folded_name TEXT NOT NULL,
    kind TEXT NOT NULL,
    language TEXT NOT NULL,
    oid TEXT NOT NULL,
    PRIMARY KEY(repo,revision,path,line)
);
CREATE INDEX search_symbols_name ON search_symbols(repo,revision,folded_name,language,kind);
CREATE INDEX search_symbols_blob ON search_symbols(repo,revision,oid,language);
CREATE INDEX search_documents_blob ON search_documents(repo,revision,oid) WHERE kind='code';
