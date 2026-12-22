-- [INPUT]: 已存在的平台任务表
-- [OUTPUT]: 带退避时间的持久任务调度
-- [POS]: 追加迁移。失败任务在 Rust 调度中心按可执行时间恢复
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

ALTER TABLE platform_tasks ADD COLUMN available_at BIGINT NOT NULL DEFAULT 0;
