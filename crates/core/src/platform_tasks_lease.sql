-- [INPUT]: 已存在的平台任务表
-- [OUTPUT]: 带租约令牌的平台任务表，阻止过期 worker 写回新租约
-- [POS]: 追加迁移。保留 platform_tasks.sql 历史摘要
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

ALTER TABLE platform_tasks ADD COLUMN lease_token TEXT NOT NULL DEFAULT '';
