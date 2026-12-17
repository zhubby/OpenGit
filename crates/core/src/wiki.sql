-- [INPUT]: 仓库、Wiki 相对路径与按顺序写入的页面修订
-- [OUTPUT]: 每页不可变历史和每仓库单调递增的快照游标
-- [POS]: SQLite 和 PostgreSQL 共用，仓库清除时级联清除所有版本
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE wiki_revisions(
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    version BIGINT NOT NULL CHECK(version > 0),
    seq BIGINT NOT NULL CHECK(seq > 0),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    author TEXT NOT NULL REFERENCES principals(name),
    updated BIGINT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('created','updated','deleted','restored')),
    source_version BIGINT NOT NULL,
    PRIMARY KEY(repo,path,version),
    UNIQUE(repo,seq)
);
CREATE INDEX wiki_snapshot ON wiki_revisions(repo,path,seq);
