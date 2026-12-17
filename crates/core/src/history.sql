-- [INPUT]: 已落地的协作记录和稳定外部标识
-- [OUTPUT]: 外部 ID、来源编号与本地记录的映射和内容摘要
-- [POS]: 随仓库清除，独立于路径和可变的登录名
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE history_mappings(
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    seq BIGINT NOT NULL,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    external_id TEXT NOT NULL,
    original_number BIGINT NOT NULL,
    digest TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(repo,seq),
    UNIQUE(repo,source,kind,external_id)
);
CREATE UNIQUE INDEX history_parent ON history_mappings(repo,source,original_number)
    WHERE kind IN ('issue','mr');
CREATE INDEX history_page ON history_mappings(repo,source,seq);
