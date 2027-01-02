# crates/git-storage/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 识别 OpenGit MR 引用。遍历对象图时在单次调用内缓存最多 65,536 个对象的类型，逐条检查引用类型，核对摘要并回收。
- integrity.rs 核对 Pack 和索引配对及 SHA-1 摘要。
- incoming.rs 隔离和校验 Pack，以 64 KiB 缓冲合并索引写入，确认尾块写入成功后提交索引。按引用目标核对本仓对象图，保留子模块指针。清理中断的隔离目录。

[PROTOCOL]: Update this header on change, then check AGENTS.md
