-- [INPUT]: 个人或仓库代码片段、作者与文件版本
-- [OUTPUT]: 稳定的片段标识、当前版本指针与不可变的历史内容
-- [POS]: SQLite 与 PostgreSQL 共用，仓库物理清理时级联删除片段和历史
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE snippets(
    id TEXT PRIMARY KEY,
    repo TEXT REFERENCES repos(id) ON DELETE CASCADE,
    owner TEXT NOT NULL REFERENCES principals(name),
    version BIGINT NOT NULL CHECK(version > 0),
    created BIGINT NOT NULL
);
CREATE INDEX snippets_private ON snippets(owner,id) WHERE repo IS NULL;
CREATE INDEX snippets_shared ON snippets(repo,id) WHERE repo IS NOT NULL;
CREATE TABLE snippet_versions(
    snippet TEXT NOT NULL REFERENCES snippets(id) ON DELETE CASCADE,
    version BIGINT NOT NULL CHECK(version > 0),
    title TEXT NOT NULL,
    editor TEXT NOT NULL REFERENCES principals(name),
    updated BIGINT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(snippet,version)
);
