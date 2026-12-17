-- [INPUT]: OpenGit 仓库和完成校验的大文件
-- [OUTPUT]: 仓库范围的 SHA-256 摘要与长度
-- [POS]: 校验和离线回收共用同一对象清单
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE lfs_objects (
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    oid TEXT NOT NULL CHECK(length(oid)=64),
    size BIGINT NOT NULL CHECK(size >= 0),
    PRIMARY KEY(repo,oid)
);
