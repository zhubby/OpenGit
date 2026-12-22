-- [INPUT]: 平台任务请求和账号身份
-- [OUTPUT]: 可恢复的任务状态、租约、幂等键和调度索引
-- [POS]: 追加迁移。任务状态由 Rust 调度中心持久化，账号只用于权限和审计
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE platform_tasks(
    id TEXT PRIMARY KEY,
    actor TEXT NOT NULL REFERENCES principals(name) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    request_key TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','failed','cancelled')),
    attempts BIGINT NOT NULL DEFAULT 0,
    created BIGINT NOT NULL,
    updated BIGINT NOT NULL,
    lease_until BIGINT NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX platform_tasks_request ON platform_tasks(actor,kind,request_key)
    WHERE request_key<>'';
CREATE INDEX platform_tasks_queue ON platform_tasks(state,created,id);
CREATE INDEX platform_tasks_actor ON platform_tasks(actor,updated,id);
