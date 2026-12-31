# crates/git/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 实现建仓、引用加锁与提交前回调、保留模式的文件编辑和内存合并。
- read.rs 在目录内复用对象库，按提交 ID 复用首父路径条目，输出有界查询、流式 Raw 文件和 tar/ZIP 归档，验证 ZIP 目录计数和 UTF-8 文件名。提交历史按路径和文件模式过滤，仅为当前页完整日志行回传作者邮箱供核心匹配，四列日志保持原样。提交补丁对比空树或指定直接父提交，识别改名和二进制文件。
- atomic.rs 通过同卷原子改名一次提交多引用更新。

[PROTOCOL]: Update this header on change, then check AGENTS.md
