-- [INPUT]: 个人账号和已校验的代码搜索条件
-- [OUTPUT]: 以账号和名称隔离的查询定义及版本
-- [POS]: SQLite 与 PostgreSQL 共用，查询结果不持久化
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE saved_searches(
    login TEXT NOT NULL REFERENCES principals(name),
    name TEXT NOT NULL,
    body TEXT NOT NULL,
    version BIGINT NOT NULL,
    updated BIGINT NOT NULL,
    PRIMARY KEY(login,name)
);
