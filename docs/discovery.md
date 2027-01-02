<!--
[INPUT]: OpenGit 代码与符号检索、保存查询、版本比较、发布说明和来源查询 RPC。
[OUTPUT]: og 调用示例、多仓查询、权限、签名游标、按仓回退、SQLite 分批构建、索引覆盖与扫描限制。
[POS]: SQLite 和 PostgreSQL 共用的检索和查询管理接口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 跨仓检索、版本比较和发布来源

登录后可用 `og api` 从标准输入读取 Protobuf JSON。以下示例使用 `alice/demo` 和已有的两个标签。显式限制了作用域的令牌还要具备各接口列出的权限。

## 检索代码

```sh
printf '%s\n' '{"query":"初始化","path":"src","limit":20}' | og api SearchCode -i -
printf '%s\n' '{"repos":["alice/demo"],"query":"初始化","revision":"v2"}' | og api SearchCode -i -
```

`SearchCode` 需要 `code:read`。省略 `repos` 会检索调用者当前可读的仓库。显式指定时最多传入 200 个仓库名或 ID，其中任何一个不可读都会返回 `NotFound`。仓库名与 ID 解析后按仓库去重。空仓库默认跳过。显式指定的仓库去重后只有一个，且指定的非 HEAD 版本不存在时返回 `NotFound`。多仓检索会跳过缺少指定版本的仓库。默认搜索每个仓库的 HEAD，可传入分支、标签或可达提交。路径按完整目录或文件名筛选。

Web 的 `/search` 页面通过同源 `GET /api/search` 调用代码、统一资源或符号查询。顶栏按仓库、代码、Issue、合并请求和发布分组，点击代码命中可直达源码行。搜索页可选择多个仓库、版本和路径，统一资源查询支持保存、重跑与删除，保存后仍保留全部指定仓库。重跑时调用服务端保存的条件，显式包含已失去访问权的仓库时将返回 `NotFound`。

简单代码查询在 UTF-8 文本中逐行匹配区分大小写的字面量，查询长度为 1 到 512 字节，每行只返回一个命中和附近的片段。每页默认 50 项，最多 200 项。代码、统一资源和符号搜索在 `truncated` 为真时可将 `next_cursor` 原样传入下一次请求的 `cursor`。签名游标有效期 15 分钟，按接口隔离并绑定当前用户、条件、仓库、可见路径规则和解析后的提交。每页重新授权。刷新搜索页从当前页的起始游标读取。升级、服务重启、过期或范围变化导致游标不可用时，从第一页重新搜索。旧代码客户端仍可将 `next` 传入 `after`，数字偏移与游标不能同时使用。数字偏移不检测分支或权限变化。

默认分支更新后，服务提交幂等的 `search.index` 任务。worker 按提交写入文档和符号，复用未变化 blob 的逐行文档，每批最多写入 512 行。Wiki 变更在原事务内按仓库、提交和事件 ID 排队。索引只收录当前未删除的 Wiki 页面。已就绪的同一提交只需更新元数据，显式全量重建仍会遍历 Git 树。

SQLite 在不同文件之间释放写锁。每批最多处理 128 个目录项，处理满 200 毫秒后在下一个目录项前让出写锁，单个文件的行与符号仍一起写入。每批重新核对并续租任务。构建期间保留 `building` 状态，最后一批刷新协作元数据并将索引标记为 `ready`。中断后重新领取会清理该版本的未完成记录并从头构建。PostgreSQL 的文件遍历仍在同一事务内完成。

查询按仓库选择读取路径。版本匹配且索引就绪时优先读持久文档。仓库、Issue、合并请求、发布和 Wiki 仍与当前记录和可见性核对，发生变化时回退到实时读取。代码索引缺失、版本不符或存在路径规则时，仅该仓库从 Git 扫描。多词、短语和排除词等结构化代码查询直接从 Git 验证完整语义。各仓共用分页偏移，回退扫描共享预算。统一资源响应中的 `index_lag` 表示查询需要回退，`partial` 表示覆盖不完整，二者都与能否继续翻页独立。

实例管理员可通过 `GetSearchIndexStatus` 查看每个仓库的持久索引状态，并通过 `RebuildSearchIndex` 触发单仓或全量重建。默认分支已变化而索引仍指向旧 revision 时状态为 `stale`。命令行对应 `og search index status` 和 `og search index rebuild --repo owner/name|--all`，加 `--wait` 等待平台任务终态。重建任务仍由 `search.index` worker 执行，失败会保留错误摘要并遵循平台重试策略。

统一资源结果在可见性和新鲜度核对后按固定相关性权重排序。标题精确匹配优先于标题前缀和标题包含匹配，随后考虑对象标识、路径、摘要和正文。相同分数使用类型、仓库、路径、编号、对象标识和标题作为稳定键。`SearchResource.score` 仅表示当前固定权重下的相对排序分数，不代表权限或质量评级。代码结果保留路径和行号顺序以兼容现有分页游标。

查询语法支持空格分词、双引号短语和 `-term` 排除词。所有必选词都要在候选文本中出现，排除词出现时结果被过滤。未闭合引号或仅包含排除词会返回 `InvalidArgument`。简单代码查询继续保持区分大小写的字面量语义，结构化查询按大小写不敏感的词项语义匹配。索引读取、旧路径回退和 Web fixture 使用同一套结构化匹配规则。

服务最多缓存 8 个仓库的提交目录快照，只记录路径和对象 ID。仓库更新后按新提交重建，重启时自动清空。单个快照最多访问 20,000 个目录项，深度上限为 128，文件路径总量约 1 MiB。单次请求按仓库累计约 100,000 个目录项，读取内容最多 64 MiB。跳过二进制文件。遇到超过 2 MiB 的文件、非 UTF-8 文本或路径、扫描预算耗尽时，`incomplete` 表示覆盖不完整。缩小仓库集合或路径可减少读取量。1.18.5 起持久索引也按路径记录超大文件和非 UTF-8 文本的覆盖缺口，无法解码的路径按全仓标记。标记不进入命中、行号、文档数或分页偏移。旧索引需执行 `og search index rebuild --all --wait` 后才能报告这些缺口。

可读文本会按不可变 Git blob ID 共享一个内存中的三字节过滤索引。索引最多占用约 4 MiB，并保留 8,192 个文件条目。过滤器只用于跳过不可能命中的 blob，最终结果始终逐行精确匹配。新提交和服务重启不需要迁移索引，首次查询按需构建，权限判断仍在每次请求中执行。

## 检索符号声明

在 Web 的 `/search` 页面展开「筛选条件」，选择「符号」。输入部分符号名，或填写「精确符号名」。点击结果可打开搜索时的提交和声明行，分支继续推进后链接仍指向该提交。打开文件时会再次检查权限和提交可达性。符号模式独立于统一资源筛选，暂不支持保存查询。

```sh
og search symbols serve --repos alice/demo --language rust --kind function --path src
og search symbols --name Serve --repos alice/demo --revision v2 --json
```

`SearchSymbols` 需要 `code:read`，沿用代码检索的仓库去重、引用可达性和路径权限规则。名称子串 `query` 和完整名称 `name` 至少提供一项，各自最多 512 字节。指定两项时必须同时命中。名称、声明类型 `kind` 和语言 `language` 的匹配忽略 ASCII 大小写。路径按完整文件或目录匹配。这里的空格、引号和减号都按字面量处理。Web API 使用 `kind=symbol` 选择模式，另用 `symbolKind` 指定声明类型。

当前按文件扩展名识别 Rust、TypeScript、JavaScript、Python、Go、Java、Kotlin、Scala、C 和 C++。轻量提取器每行最多识别一个声明，名称上限 256 字节，声明行预览上限 512 字节。复杂多行声明、宏展开和动态生成的对象可能漏检。查找引用、调用位置或其他语言时可使用代码检索。结果中的 `oid` 是文件 blob ID，`url` 中的 `ref` 是提交 ID。

- 每页默认 50 条，最多 200 条。按仓库顺序、路径和行号排列，过滤不可见路径后分页。`truncated` 为真时保留筛选条件，把 `next_cursor` 传给下一次请求的 `cursor`。
- 游标有效期为 15 分钟，绑定当前用户、查询、可见仓库、提交、适用的路径规则和已返回的声明顺序。同一提交的索引在两页间建好时，已读结果一致即可继续。游标过期、服务重启、权限或提交变化、已读结果不一致时需从首页重新搜索。
- 只有目标提交与当前默认分支一致且符号索引就绪时才读索引。否则直接扫描可达提交并设置 `index_lag`，查历史版本也会出现此提示。空仓库默认跳过。
- `partial` 表示索引或扫描存在覆盖缺口，例如受支持的文件超过 2 MiB、二进制内容、无效 UTF-8 或回退扫描达到上述目录和读取预算。它与能否继续翻页相互独立。索引的覆盖状态按仓库记录，无法据此判断某个文件是否命中。

## 保存和重跑查询

`SaveSearch` 按账号和名称保存条件。名称为 1 至 80 字节，以 ASCII 字母或数字开头，允许字母、数字、点、连字符和下划线。名称统一转为小写，不能包含连续的点或以点结尾。查询定义仅能用本人的完整个人令牌访问。

```sh
og search save init 初始化 --repos alice/demo --path src
og search view init --json
og search rerun init -L 10 --json
og search save init 启动 --repos alice/demo --path src --version 1
og search list --after a
og search delete init --yes
```

- 创建时版本为 0，成功后为 1。再次保存时提供最近读取的版本号和完整条件。名称冲突返回 `AlreadyExists`，版本过期返回 `Aborted`。
- `GetSavedSearch` 返回定义。`ListSavedSearches` 按名称分页，下一页的 `after` 取末项名称。保存时忽略搜索结果的分页参数。
- `RunSavedSearch` 按当前权限重新检索。指定的仓库名会转换为去重后的稳定 ID，仓库改名后仍有效。任一指定仓库失去权限时返回 `NotFound`。未指定仓库时始终搜索调用者当前可见的仓库。
- `DeleteSavedSearch` 只删除自己的定义。撤权后仍能查看和删除原条件，服务不会保留旧命中。

P2 统一资源保存查询在 `SavedSearch.resources` 中保存条件，与旧 `SavedSearch.search` 互斥并兼容旧代码查询编码。`RunSavedResourcesSearch` 按当前权限重新执行 repository、code、issue、merge_request、release 和 wiki 查询，分页游标不写入保存定义。Web `/search` 页面提供资源类型筛选、语法提示、名称保存、列表、运行和删除操作。写入 BFF 使用同源 CSRF 校验，fixture 模式保留与远端相同的 JSON 投影。

旧路径读取 Issue 或 MR 时最多取 200 条。达到上限会把统一资源响应的 `partial` 设为真，调用方应缩小仓库或查询条件后重试。持久索引就绪且新鲜时不受该回退上限影响。

## 比较版本

```sh
printf '%s\n' '{"repo":"alice/demo","base":"refs/tags/v1","head":"refs/tags/v2","limit":50}' | og api CompareVersions -i -
```

`CompareVersions` 需要 `code:read`。提交列表包含从 head 可达且从 base 不可达的提交，文件增删行数按两个版本的树直接比较。省略 base 时从空树开始。可用 `path` 限定文件或目录。二进制文件和超出 2 MiB 文本比较限制的文件仍列出路径，行数可能为零。

提交和文件列表共用 `limit`，独立分页。分别查看 `truncated` 和 `filesTruncated`，把 `next` 和 `nextFile` 传给下一页的 `after` 和 `fileAfter`。续读可用响应中的完整 base 和 head 提交 ID 固定比较范围。

## 生成发布说明与查询来源

```sh
printf '%s\n' '{"repo":"alice/demo","tag":"v2"}' | og api GenerateReleaseNotes -i -
printf '%s\n' '{"repo":"alice/demo","tag":"v2"}' | og api GetReleaseProvenance -i -
```

`GenerateReleaseNotes` 需要 `releases:read` 和 `code:read`。维护者可预览草稿说明。服务以最近一个已发布版本为基线，按发布时间排序，同秒按发布记录顺序区分。首次发布从全部可达历史生成。返回 Markdown、目标提交和最多 200 条提交摘要，超出时标记 `truncated`。生成操作不会修改版本，可将审核后的 `body` 交给 `UpdateRelease` 保存。

`GetReleaseProvenance` 仅支持已发布版本。因包含检查详情，还需要 `issues:read`。服务核对当前标签仍指向发布记录绑定的提交，再返回提交和标签对象 ID、签名、发布作者、附件登记的 SHA-256 及当前 CI 检查。提交或附注标签至少有一个签名受信且全部已登记检查成功时，`verified` 为真。没有登记检查时仍需受信签名。该字段不证明 CI 已执行，也不证明构建环境可信。附件内容在下载时校验。
