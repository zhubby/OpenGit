<!--
[INPUT]: Git LFS Basic 批量协议、仓库权限与存储布局。
[OUTPUT]: Web 仓库导入、客户端接入、服务端维护和兼容范围。
[POS]: 补充 Git HTTP、SSH 与可选 gRPC 远端的使用说明。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# Git LFS 大文件

服务端开启 `OPENGIT_GIT_HTTP_LISTEN` 即可。远程部署使用 HTTPS，证书和端口设置见[运维手册](operations.md)。客户端需要安装 Git LFS，在提示时输入 OpenGit 用户名和访问令牌，可交给 Git 的凭据管理器保存。请勿把令牌写入远端地址。

[Web 仓库导入](imports.md#预检与确认)会扫描可达历史中的 LFS 指针，包括当前分支已经删除的文件。导入进程在预检时下载并核验源对象，确认后补传到目标、回读内容，再发布 Git 引用。来源缺少对象时预检停止。发布前中断时，已登记的对象仍占目标配额。使用 `og repo import` 只迁移 Git 历史，需要按下文单独传输 LFS 数据。

## 使用 HTTPS

在已有的 Git 仓库中执行以下命令。示例使用仓库目录中的 `sample.bin`，远端已创建空仓库。

```sh
git remote add origin https://git.example.org:8443/alice/demo.git
git lfs install --local
git lfs track '*.bin'
git add .gitattributes sample.bin
git commit -m 'Store binary files in LFS'
git push -u origin HEAD
git lfs ls-files
```

已有克隆可以运行 `git lfs install --local` 和 `git lfs pull` 下载当前版本。迁出包含历史分支和标签的完整仓库时，也需执行 `git lfs fetch --all`，再对目标远端执行 `git lfs push --all <remote>`。

## 使用 SSH 或 opengit://

Git 对象可继续走 SSH 或 gRPC 远端。LFS 单独使用对应仓库的 HTTPS 地址和访问令牌。首次克隆可跳过自动下载，再配置当前仓库目录。

```sh
GIT_LFS_SKIP_SMUDGE=1 git clone ssh://git@git.example.org:2222/alice/demo.git
cd demo
git lfs install --local
git config --local lfs.url https://git.example.org:8443/alice/demo.git/info/lfs
git lfs pull
```

## 权限、存储与维护

- 下载需要读取权限，上传需要写入权限。归档仓库禁止上传。批量请求使用 Basic 身份验证，传输凭据仅对特定仓库、对象和操作有效，10 分钟后或服务重启后失效。撤销原令牌后，新传输立即失效，活动传输会定期复核权限。
- 支持 Git LFS Batch API 和 `basic` 传输。每批最多 1000 个对象，请求体上限 1 MiB。上传需要 `Content-Length`，服务端按块校验长度和 SHA-256。当前不支持文件锁、分片续传和纯 SSH 的 LFS 传输。
- SQLite 单机模式把对象清单写入应用数据目录的元数据库，PostgreSQL 模式写入外部数据库。两种模式都把文件放在 `OPENGIT_DATA/repos/<仓库 ID>/lfs/objects/`，计入仓库配额。派生与跨仓库操作只会带上对应 Git 对象图里的有效 LFS 指针所引用的已登记文件。
- 停服执行 `opengit backup` 和 `opengit restore` 时，文件和清单一起转移。使用 `opengit verify` 校验已登记对象的摘要和长度。`opengit gc` 清理事务中断遗留的未登记对象，保留已上传且尚未推送 Git 引用的文件。彻底清除仓库后，它的文件随仓库目录一起回收。
