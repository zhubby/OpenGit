-- [INPUT]: 仓库内的讨论分类、主题与回复
-- [OUTPUT]: 仓库级分页、版本检查和删除级联
-- [POS]: SQLite 和 PostgreSQL 共用迁移，主题和回复的 ID 来自创建事件
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE forum_categories(
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    PRIMARY KEY(repo,name)
);
CREATE TABLE forum_topics(
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    id BIGINT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    author TEXT NOT NULL REFERENCES principals(name),
    closed BOOLEAN NOT NULL DEFAULT FALSE,
    answer BIGINT NOT NULL DEFAULT 0,
    version BIGINT NOT NULL DEFAULT 1,
    created BIGINT NOT NULL,
    updated BIGINT NOT NULL,
    PRIMARY KEY(repo,id)
);
CREATE INDEX forum_by_category ON forum_topics(repo,category,id);
CREATE TABLE forum_replies(
    repo TEXT NOT NULL,
    topic BIGINT NOT NULL,
    id BIGINT NOT NULL,
    reply_to BIGINT NOT NULL DEFAULT 0,
    body TEXT NOT NULL,
    author TEXT NOT NULL REFERENCES principals(name),
    version BIGINT NOT NULL DEFAULT 1,
    created BIGINT NOT NULL,
    updated BIGINT NOT NULL,
    PRIMARY KEY(repo,topic,id),
    FOREIGN KEY(repo,topic) REFERENCES forum_topics(repo,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX forum_reply_cursor ON forum_replies(repo,id);
CREATE INDEX forum_by_parent ON forum_replies(repo,topic,reply_to);
