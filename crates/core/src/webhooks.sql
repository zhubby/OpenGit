-- [INPUT]: 已有的仓库和按提交顺序分配的事件 ID
-- [OUTPUT]: 仓库订阅、密文和事务内登记的待投递事件、最近结果
-- [POS]: 格式 15，SQLite 与 PostgreSQL 共用。删除订阅同时取消任务
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE webhooks(
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    sealed TEXT NOT NULL,
    actions TEXT NOT NULL,
    active BOOLEAN NOT NULL,
    version BIGINT NOT NULL
);
CREATE INDEX webhooks_repo ON webhooks(repo,active);
CREATE TABLE webhook_deliveries(
    hook TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    attempts BIGINT NOT NULL DEFAULT 0,
    http_status BIGINT NOT NULL DEFAULT 0,
    updated BIGINT NOT NULL,
    retry_at BIGINT NOT NULL,
    error TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(hook,event)
);
CREATE INDEX webhook_due ON webhook_deliveries(retry_at,event,hook) WHERE retry_at>0;
