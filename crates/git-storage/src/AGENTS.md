# crates/git-storage/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 识别 OpenGit MR 引用。遍历对象图、核对摘要并回收。
- integrity.rs 核对 Pack 和索引配对及 SHA-1 摘要。
- incoming.rs 隔离和校验 Pack，按引用目标核对本仓对象图，保留子模块指针。清理中断的隔离目录。

[PROTOCOL]: Update this header on change, then check AGENTS.md
