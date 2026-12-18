-- [INPUT]: 已存在的合并队列记录
-- [OUTPUT]: 可在进程重启后恢复的失败退避状态
-- [POS]: 由顺序迁移在同一事务内创建，随队列记录级联清理
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE merge_queue_backoff(
    repo TEXT,
    number BIGINT,
    created BIGINT NOT NULL,
    failures BIGINT NOT NULL,
    reason TEXT NOT NULL,
    retry_at BIGINT NOT NULL,
    PRIMARY KEY(repo,number),
    FOREIGN KEY(repo,number) REFERENCES merge_queue(repo,number) ON DELETE CASCADE
);
CREATE INDEX merge_queue_backoff_retry ON merge_queue_backoff(retry_at);
