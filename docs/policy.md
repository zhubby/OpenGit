<!--
[INPUT]: 组织策略、RefRule、SSH 公钥、CODEOWNERS、服务令牌轮换和合并预览接口
[OUTPUT]: 生效规则、提交历史与差异的读取限制、部署授权和轮换、签名验证和持续集成接入步骤
[POS]: 供仓库管理员、评审人和自动化任务维护者使用
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 仓库保护和合并检查

[管理接口](../proto/opengit.proto)在 PostgreSQL 和 SQLite 上使用同一套规则。仓库管理员调用 `SetRefRule`，同一仓库内按完整 `pattern` 新建或替换。传入 `remove=true` 删除这一条。仓库读者用 `ListRefRules` 查看所有规则。

## 路径级代码权限

仓库管理员可通过 `SetPathRule` 配置 `read` 或 `write` 动作的 `allow`、`deny` 规则。`subject` 可填账号、`team/团队名` 或 `*`。规则模式使用 `*` 通配符，命中目录时也覆盖其子路径。显式 `deny` 始终优先于 `allow`。当前用户存在任意 `allow` 规则时，未命中 allow 的路径默认拒绝，只有 deny 规则时则按黑名单处理。相同路径、主体和动作的 allow 与 deny 可以同时存在，删除时须指定对应 effect。

当前账号适用任何路径级 `read` 规则时，服务会拒绝提交历史、提交详情和父提交补丁查询。即使指定可读路径，提交说明仍可能涉及受限文件。

路径规则会在代码文件、目录、日志、差异、搜索、版本比较、Security 文件、文件提交、摘取提交、引用变更、合并和 Git 推送前复核。含 `read` 规则的仓库暂不提供完整 Git fetch 和 tar 归档，防止对象包或归档流绕过路径过滤。规则变化记录为仓库事件，备份和跨数据库恢复保留规则。

## 查询生效规则与轮换密钥

`og branch policy main -R acme/demo --json` 或 `og branch policy refs/tags/v1 -R acme/demo` 调用 `GetRefPolicy`。结果同时列出命中规则和合并后的要求。审批数取最大值，检查取并集，各名单须同时满足。`push_access` 和 `merge_access` 只表示角色、归档状态与名单是否允许操作。强推、删除、已有分支的 MR 要求、已发布标签锁定、提交签名及检查仍单独校验。

原登记人仍具备仓库管理权限时可用 `og deploy-key rotate KEY_ID next.pub -R acme/demo --yes`。仅提供新 Ed25519 公钥。服务沿用登记人、名称、读写权限与到期时间，生成新 ID 并撤销旧 ID。重复公钥、过期密钥或轮换失败不会撤销旧记录。其他管理员可撤销后另行登记，按新登记人重新核对分支名单。

## 组织默认权限与团队继承

组织所有者通过 `SetOrgDefault` 指定组织成员访问本组织仓库的默认角色，`role=0` 表示不额外授权，1 至 5 分别授予读取、分流、写入、维护和管理权限。组织外的用户不受此设置影响。默认角色与直接授权、团队授权取最高值，再受令牌范围限制。成员使用完整个人令牌调用 `GetOrgPolicy`，可查看当前默认角色和团队继承关系。

先用 `SetMember` 加入组织，通过 `SetTeamMember` 建立团队成员关系。组织所有者调用 `SetTeamParent` 时，`parent` 和 `child` 填同一组织内已有成员的团队名。子团队继承所有祖先团队的授权，适用于仓库角色、推送名单、合并名单和 CODEOWNERS。允许多个父团队，禁止循环继承。设 `remove=true` 只移除指定的父子关系，其他授权来源仍生效。每次授权使用当前关系计算，仓库返回的 `sources` 以 `org/default` 和 `team/团队名` 标明来源。

## 分支与标签

例如为所有稳定版分支开启代码所有者审批和防止强推，提交以下 `RefRule`。

```json
{
  "repo": "acme/app",
  "pattern": "refs/heads/stable/*",
  "denyForce": true,
  "denyDelete": true,
  "approvals": "1",
  "codeowners": true,
  "mergeAllow": ["team/maintainers"]
}
```

- 模式以 `refs/heads/` 或 `refs/tags/` 开头。`*` 匹配任意长度的字符串，包括斜杠。所有命中的规则与仓库的 `SetRules` 保护叠加，管理员也要通过检查。
- `push_allow` 管理直接创建、推送和删除。`merge_allow` 管理合并。名单使用账号名或 `team/团队名`，空名单沿用仓库权限。进入名单还须有仓库对应权限。
- `deny_force` 禁止分支非快进更新或重指标签，`deny_delete` 禁止删除。两者同时开启可防止先删除再重新推送。
- `require_mr` 保护已有分支的更新及删除。首次建立分支由推送名单和签名规则控制。设置最少批准数、检查项、解决讨论、代码所有者审批或 `up_to_date` 都会自动启用 MR。后者要求源分支已包含目标分支当前提交。标签不支持 MR 规则。

## 签名与部署密钥

个人用户用 `AddSshKey` 登记 OpenSSH Ed25519 公钥，`ListKeyUsage` 查看最近使用时间和过期时间。`SetSshKeyExpiry` 接受登记 ID 和 Unix 秒，零清除期限，过去时间立即失效。私钥只保留在客户端。

```sh
git config gpg.format ssh
git config user.signingkey "$HOME/.ssh/id_ed25519"
git commit -S -m "Update release notes"
git tag -s v1.3.0 -m "Release 1.3.0"
```

`VerifySignature` 的 `revision` 可传分支或可达提交 SHA。校验标签本身要传完整的 `refs/tags/v1.3.0`。只有当前有效、签名人仍具备仓库写权限的个人密钥才可信。签名采用 Git SSH 格式，暂不支持 GPG 或 X.509。签名表明密钥持有人签署了对象，Git 中填写的作者邮箱另行管理。

开启 `signed` 后，每次推送会校验新引入的所有提交。新建分支以默认分支为比较基准，纯回退也检查目标提交。MR 校验相对目标分支新增的源提交，服务端生成的合并提交不会代用户签名。文件编辑和摘取提交无法代签，需在客户端签名后推送。签名标签必须是附注标签，且内含名称与推送名称一致。超过 16 MiB 的提交或附注标签对象不参与信任判定。

仓库管理员用 `AddDeployKey` 登记单仓库部署公钥，默认只读，设置 `writable=true` 最多获得写权限。可在登记时设置未来的 `expires`。实际权限还受登记人的当前权限和仓库保护限制。部署密钥不能用于签名信任。公钥指纹全局唯一。使用 `ListDeployKeys` 查看登记记录，`DeleteDeployKey` 撤销。转移或删除仓库会撤销部署密钥，恢复时要重新登记。

## CODEOWNERS

开启 `codeowners` 后，按顺序从目标分支读取首个存在的 `.github/CODEOWNERS`、`CODEOWNERS` 或 `docs/CODEOWNERS`。只接受 1 MiB 以内的 UTF-8 普通文件。缺失、空白、语法无效或不可解析的路径均阻止合并。

```text
* @acme/maintainers
/docs/ @writer @acme/maintainers
/.github/CODEOWNERS @admin
```

每行写路径模式和至少一名 `@账号` 或同组织的 `@组织/团队`。支持空行和以 `#` 开始的注释。无斜杠模式匹配任意路径分量，含斜杠模式从根目录匹配，尾随斜杠匹配目录，`*` 可以跨越斜杠。不支持取反、字符类、问号、转义和邮件地址。

从共同祖先到源分支计算变更，移动文件同时检查新旧路径。每个命中的路径都要获得最后一条匹配规则中至少一人的有效批准。未命中的路径仍遵循其他仓库规则。评审人须有写权限，作者不能自批。源分支变化后需重新评审。

`og mr status --json` 中 `owner_rules` 和 `approved_owner_rules` 按最终命中的不同规则计数。`pending_owner_patterns` 最多返回 32 条待批准模式，准入计算仍覆盖全部命中规则。`invalid_codeowners` 表示文件或路径无法解析，须先在目标分支修复。

## CI 检查合并结果

1. 仓库管理员通过 `MintToken` 创建绑定仓库的服务令牌，传入 `service=true` 和 `role=1` 即可。规则中仅写令牌 ID，例如 `<id>/build`。密钥值保存在 CI 的凭据管理系统。
2. `checks` 要求检查源提交。`merge_checks` 要求检查预期合并提交。CI 调用 `MergePreview` 获取后者的 SHA，用它调用 `Archive` 或 `ReadCode` 获取精确内容。预览引用不会出现在普通 Git 引用公告中。
3. 服务令牌调用 `ReportCheck`，填写同一 SHA、检查名、递增的 `run` 和最终状态 `success`。合并时会重新校验服务令牌的有效期和签发人的仓库权限。
4. `MergeStatus` 返回最新的 `head`、`base` 和阻塞原因。两端提交或 MR 标题发生变化时，重新生成并检查预览。启用 `merge_checks` 后只允许普通双亲合并，提交 SHA 与 CI 通过的预览一致。

### 轮换 CI 服务令牌

将服务端与 og 一起升级到 1.6.1 或更高版本。原签发人使用完整个人凭据并保有仓库管理权时，可执行以下命令。

```sh
og auth token rotate "$CI_TOKEN_ID" -o ci.next --yes
og branch policy main -R acme/demo --json
```

确认规则中出现新 ID，将 `ci.next` 的内容交给 CI 凭据管理系统，再重跑源提交和预合并提交的必需检查。已有检查保留原签发人，不计入新令牌的检查结果。直接撤销令牌不会改变规则。

自建客户端调用 `PrepareServiceTokenRotation`，提供旧 ID 和新有效期（秒）。将返回的 `token` 存入私有文件后，原样提交 `rotation` 给 `RotateServiceToken`。确认期限最多五分钟，不超过新令牌的到期时间。重启服务会使未确认的轮换失效。确认前新凭据不可使用。确认时服务端复核签发人和当前管理权限，在同一事务中沿用原仓库、名称、角色和授权范围，替换默认规则和每条引用规则中的签发人 ID，撤销旧令牌并记录 `token.rotated` 审计事件。

目标文件已存在或写入失败时，og 不会确认轮换。若确认响应丢失，先用 `og auth token list` 核对两个 ID。新 ID 已生效时使用已写入的文件。旧 ID 仍在且新 ID 不存在时，换一个新文件重试。不要手动撤销旧令牌来完成轮换。

源码中的端到端用例 `tests/scenarios/policy.rs` 覆盖签名、部署密钥、目标分支所有者、服务令牌轮换和检查重跑。
