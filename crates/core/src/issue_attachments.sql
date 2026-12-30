-- [INPUT]: Issue 或评论附件元数据
-- [OUTPUT]: 可绑定的附件登记表
-- [POS]: 格式 33，内容保存在 blobs 目录，数据库只保存元数据和归属
-- [PROTOCOL]: Update this header, then check AGENTS.md

CREATE TABLE issue_attachments(
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    number BIGINT NOT NULL DEFAULT 0,
    comment BIGINT NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    size BIGINT NOT NULL,
    sha256 TEXT NOT NULL,
    content_type TEXT NOT NULL,
    author TEXT NOT NULL REFERENCES principals(name) ON DELETE CASCADE,
    created BIGINT NOT NULL,
    UNIQUE(repo,id)
);
CREATE INDEX issue_attachments_item ON issue_attachments(repo,number,comment);
