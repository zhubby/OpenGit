// [INPUT]: 受信 Git 客户端、外部仓库地址、导入清单与 gRPC 服务端能力
// [OUTPUT]: 私有空仓库导入预检、核验与重试、裸仓库和元数据批量导出、镜像预演和同步
// [POS]: 外部传输仅在客户端执行，使用独立临时裸仓库隔离外部和本机凭证
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{state::State, *};
use opengit_remote::client::git_command;
use serde::Deserialize;
use std::{
    collections::HashSet,
    fs,
    os::unix::fs::DirBuilderExt,
    path::Path,
    process::{Command as Git, Stdio},
    time::Duration,
};

#[derive(Args, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Import {
    /// 通过 HTTPS、SSH 或本机绝对路径读取 Git 仓库
    pub(super) source: String,
    /// OpenGit 仓库名或 owner/name。默认新建，--resume 使用已有空仓库
    pub(super) name: String,
    /// 上游默认分支
    #[arg(long)]
    pub(super) branch: Option<String>,
    /// 重试首次推送。仅允许默认分支一致的私有空仓库
    #[arg(long)]
    #[serde(default)]
    pub(super) resume: bool,
    /// 下载并核验来源快照，不建仓或推送
    #[arg(long)]
    #[serde(skip)]
    pub(super) dry_run: bool,
    /// 持久保存快照、建仓意图和目标 ID，重试时先核验，禁止覆盖已变更的仓库
    #[arg(long)]
    #[serde(skip)]
    pub(super) state: Option<PathBuf>,
}
#[derive(Args)]
pub(super) struct Mirror {
    #[arg(value_parser=["pull","push"])]
    direction: String,
    remote: String,
    /// 同步状态。预演不会读取或写入该文件
    #[arg(long, required_unless_present = "dry_run")]
    state: Option<PathBuf>,
    /// 仅显示引用变更计划，预演一次，不推送
    #[arg(long, conflicts_with = "interval")]
    dry_run: bool,
    /// 每轮完成后等待的秒数。省略时只运行一轮
    #[arg(long,value_parser=clap::value_parser!(u64).range(1..=86400))]
    interval: Option<u64>,
    #[arg(long,default_value_t=2,value_parser=clap::value_parser!(u8).range(0..=10))]
    retries: u8,
    /// 允许覆盖非快进更新
    #[arg(long)]
    force: bool,
    /// 允许删除源仓库没有的分支、标签和 notes
    #[arg(long)]
    prune: bool,
    #[arg(long)]
    yes: bool,
}

pub(super) fn external(url: &str) -> Result<Git> {
    ensure!(!url.chars().any(char::is_control), "Git 地址包含控制符");
    let protocol = if Path::new(url).is_absolute() {
        "file"
    } else {
        ensure!(
            url.starts_with("https://") || url.starts_with("ssh://"),
            "请使用 HTTPS、SSH 或本地绝对路径"
        );
        let parsed = reqwest::Url::parse(url).context("Git 地址无效")?;
        ensure!(
            parsed.password().is_none()
                && parsed.query().is_none()
                && parsed.fragment().is_none()
                && parsed.host().is_some()
                && (parsed.username().is_empty()
                    || parsed.scheme() == "ssh" && parsed.username() == "git"),
            "请使用无凭证的克隆地址"
        );
        if parsed.scheme() == "ssh" {
            "ssh"
        } else {
            "https"
        }
    };
    let mut cmd = git_command();
    // 不把上游服务的诊断和 Git 凭证助手重写的地址传到终端或状态文件。
    cmd.stderr(Stdio::null())
        .env("GIT_ALLOW_PROTOCOL", protocol)
        .env_remove("OPENGIT_CONFIG_DIR");
    Ok(cmd)
}
pub(super) const REFS: [&str; 3] = [
    "refs/heads/*:refs/heads/*",
    "refs/tags/*:refs/tags/*",
    "refs/notes/*:refs/notes/*",
];

pub(super) fn sandbox<'a>(cmd: &'a mut Git, dir: &Path) -> &'a mut Git {
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_COMMON_DIR",
    ] {
        cmd.env_remove(key);
    }
    cmd.current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
}
fn execute(cmd: &mut Git, dir: &Path, action: &str) -> Result<()> {
    let status = sandbox(cmd, dir)
        .stdout(Stdio::null())
        .status()
        .context("请安装系统 Git")?;
    ensure!(status.success(), "Git {action} 失败");
    Ok(())
}
pub(super) fn prepare(cmd: &mut Git) -> &mut Git {
    cmd.args([
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "fetch.fsckObjects=true",
        "-c",
        "http.followRedirects=false",
    ])
}
fn fetch(cmd: &mut Git, dir: &Path, url: &str, branch: &str) -> Result<()> {
    execute(
        // 全局模板可含额外引用，不能把本机模板里的分支带入镜像或导出。
        prepare(&mut git_command()).args([
            "init",
            "--bare",
            "--quiet",
            "--template=",
            "--initial-branch",
            branch,
        ]),
        dir,
        "init",
    )?;
    execute(
        prepare(cmd)
            .args(["fetch", "--no-tags", "--no-recurse-submodules", "--", url])
            .args(REFS),
        dir,
        "fetch",
    )
}

fn local(cx: &Client, repo: &Repository) -> String {
    format!("opengit://{}/{}", cx.session.server.host, repo.id)
}

pub(super) async fn resume_target(
    cx: &mut Client,
    target: &str,
    branch: &str,
    dir: &Path,
) -> Result<Repository> {
    let path = if target.contains('/') {
        target.to_owned()
    } else {
        let login = rpc!(cx, profile, User::default()).login;
        format!("{login}/{target}")
    };
    let repo = cx.repository(path).await?;
    ensure!(
        !repo.internal && !repo.archived && repo.transfer_to.is_empty(),
        "只能向未归档且没有待处理转移的私有仓库恢复导入"
    );
    ensure!(
        repo.branch == branch,
        "目标仓库默认分支为 {}，与上游 {branch} 不一致",
        repo.branch
    );
    let status = sandbox(prepare(&mut repo::adapter(cx)?), dir)
        .args([
            "ls-remote",
            "--exit-code",
            "--refs",
            "--",
            &local(cx, &repo),
        ])
        .stdout(Stdio::null())
        .status()
        .context("无法查询目标仓库引用")?;
    match status.code() {
        Some(2) => Ok(repo),
        Some(0) => bail!("目标仓库已有引用。请核对已导入的内容，需要同步时使用 repo mirror pull"),
        _ => bail!("无法确认目标仓库为空"),
    }
}

async fn require_import_guard(cx: &mut Client) -> Result<()> {
    let health = cx.api.health(Empty {}).await?.into_inner();
    ensure!(
        health.import_empty_guard,
        "服务端不支持导入时的空仓检查，请先升级到 OpenGit 1.3.0 或更高版本"
    );
    Ok(())
}

async fn import_one(cx: &mut Client, entry: Import) -> Result<Repository> {
    let temp = tempfile::tempdir()?;
    let branch = if let Some(branch) = entry.branch {
        branch
    } else {
        let mut cmd = external(&entry.source)?;
        let head = sandbox(prepare(&mut cmd), temp.path())
            .args(["ls-remote", "--symref", "--", &entry.source, "HEAD"])
            .output()?;
        ensure!(head.status.success(), "查询默认分支失败");
        String::from_utf8(head.stdout)?
            .lines()
            .find_map(|l| l.strip_prefix("ref: refs/heads/")?.strip_suffix("\tHEAD"))
            .context("无法判断上游默认分支，请指定 --branch")?
            .to_owned()
    };
    fetch(
        &mut external(&entry.source)?,
        temp.path(),
        &entry.source,
        &branch,
    )?;
    execute(
        prepare(&mut git_command()).args([
            "show-ref",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ]),
        temp.path(),
        "show-ref",
    )
    .context("找不到上游默认分支，请检查 --branch")?;
    let r = if entry.resume {
        resume_target(cx, &entry.name, &branch, temp.path()).await?
    } else {
        let (owner, name) = entry.name.split_once('/').unwrap_or(("", &entry.name));
        rpc!(
            cx,
            create_repository,
            NewRepo {
                owner: owner.into(),
                name: name.into(),
                branch,
                ..Default::default()
            }
        )
    };
    execute(
        prepare(&mut repo::adapter(cx)?)
            .args(["push", "--atomic", "--push-option"])
            .arg(format!("opengit.import-empty={}", r.version))
            .args(["--", &local(cx, &r)])
            .args(REFS),
        temp.path(),
        "push",
    )
    .with_context(|| {
        format!(
            "目标仓库 {}/{} 已创建，请核对引用。若仍为空，可用 repo import --resume 重试",
            r.owner, r.name
        )
    })?;
    Ok(r)
}

pub(super) async fn import(cx: &mut Client, entry: Import) -> Result<()> {
    require_import_guard(cx).await?;
    if entry.dry_run || entry.state.is_some() {
        return import_state::run(cx, entry).await;
    }
    let result = import_one(cx, entry).await?;
    cx.show(&result, format!("已导入 {}/{}", result.owner, result.name))
}
pub(super) async fn batch(cx: &mut Client, manifest: PathBuf) -> Result<()> {
    let imports: Vec<Import> = serde_json::from_reader(fs::File::open(manifest)?)?;
    ensure!(!imports.is_empty(), "导入清单为空");
    for item in &imports {
        external(&item.source)?;
    }
    require_import_guard(cx).await?;
    let mut results = Vec::new();
    let mut failures = 0;
    for item in imports {
        let name = item.name.clone();
        match import_one(cx, item).await {
            Ok(r) => results.push(json!({"name":name,"id":r.id})),
            Err(e) => {
                failures += 1;
                results.push(json!({"name":name,"error":e.to_string()}));
            }
        }
    }
    cx.show(&results, serde_json::to_string_pretty(&results)?)?;
    ensure!(failures == 0, "{failures} 个仓库导入失败");
    Ok(())
}
pub(super) async fn export(cx: &mut Client, output: PathBuf, metadata: bool) -> Result<()> {
    let repo = cx.repo(None)?;
    if metadata {
        let stream = rpc!(cx, export, Repo { repo });
        return code::download(cx, stream, output).await;
    }
    let r = cx.repository(repo).await?;
    ensure!(
        !output.try_exists()? && !output.is_symlink(),
        "目标目录已存在"
    );
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let temp = tempfile::tempdir_in(parent)?;
    fetch(
        &mut repo::adapter(cx)?,
        temp.path(),
        &local(cx, &r),
        &r.branch,
    )?;
    fs::rename(temp.path(), &output)?;
    cx.show(&json!({"path":output}), output.display())
}

async fn export_one(
    cx: &mut Client,
    name: &str,
    output: &Path,
    metadata: bool,
    seen: &mut HashSet<String>,
) -> Result<serde_json::Value> {
    let r = cx.repository(name.to_owned()).await?;
    // 绝不把清单中的名字或远端路径直接拼入文件名，重命名后仍沿用同一标识。
    ensure!(
        r.id.len() == 32 && r.id.bytes().all(|b| b.is_ascii_hexdigit()),
        "服务端返回无效仓库 ID"
    );
    ensure!(seen.insert(r.id.to_ascii_lowercase()), "清单内仓库重复");
    let dest = output.join(&r.id);
    let temp = tempfile::tempdir_in(output)?;
    let bare = temp.path().join("repo.git");
    fs::create_dir(&bare)?;
    fetch(&mut repo::adapter(cx)?, &bare, &local(cx, &r), &r.branch)?;
    if metadata {
        let mut stream = rpc!(cx, export, Repo { repo: r.id.clone() });
        let mut file = fs::File::create_new(temp.path().join("metadata.jsonl"))?;
        while let Some(chunk) = stream.message().await? {
            file.write_all(&chunk.data)?;
        }
        file.sync_all()?;
    }
    fs::rename(temp.path(), &dest)?;
    Ok(json!({"name":name, "repo":format!("{}/{}",r.owner,r.name), "id":r.id, "path":dest}))
}

pub(super) async fn export_batch(
    cx: &mut Client,
    manifest: PathBuf,
    output: PathBuf,
    metadata: bool,
) -> Result<()> {
    let names: Vec<String> = serde_json::from_reader(fs::File::open(manifest)?)?;
    ensure!(!names.is_empty(), "导出清单为空");
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&output)
        .context("无法新建导出目录，请确保目标不存在且父目录可写")?;
    let mut seen = HashSet::new();
    let mut results = Vec::new();
    let mut failures = 0;
    for name in names {
        match export_one(cx, &name, &output, metadata, &mut seen).await {
            Ok(result) => results.push(result),
            Err(e) => {
                failures += 1;
                results.push(json!({"name":name,"error":e.to_string()}));
            }
        }
    }
    let mut report = fs::File::create_new(output.join("results.json"))?;
    serde_json::to_writer_pretty(&mut report, &results)?;
    report.sync_all()?;
    cx.show(&results, serde_json::to_string_pretty(&results)?)?;
    ensure!(failures == 0, "{failures} 个仓库导出失败");
    Ok(())
}

fn preview(cx: &Client, cmd: &mut Git, dir: &Path) -> Result<()> {
    let result = sandbox(cmd, dir).output().context("无法预演 Git 推送")?;
    let mut plan = Vec::new();
    // Git porcelain 中的目标地址、服务端提示及诊断不属于计划。只消费逐引用状态列。
    let stdout = std::str::from_utf8(&result.stdout).context("预演含非 UTF-8 引用")?;
    for line in stdout.lines() {
        let Some((flag, fields)) = line.split_once('\t') else {
            continue;
        };
        let action = match flag {
            "*" => "create",
            "-" => "delete",
            " " => "fast-forward",
            "+" => "force",
            "!" => "rejected",
            "=" => "unchanged",
            _ => continue,
        };
        let Some((_, name)) = fields.split('\t').next().and_then(|v| v.split_once(':')) else {
            bail!("无法解析 Git 预演结果");
        };
        ensure!(name.starts_with("refs/"), "无效目标引用");
        plan.push(json!({"ref":name, "action":action}));
    }
    let report = json!({"dry_run":true,"success":result.status.success(),"refs":plan});
    cx.show(&report, serde_json::to_string_pretty(&report)?)?;
    ensure!(result.status.success(), "Git push 预演失败");
    Ok(())
}

fn sync(cx: &Client, r: &Repository, spec: &Mirror) -> Result<()> {
    let temp = tempfile::tempdir()?;
    let mut adapter = repo::adapter(cx)?;
    let local = local(cx, r);
    let mut remote = external(&spec.remote)?;
    let (src, from, dst, to) = if spec.direction == "pull" {
        (&mut remote, &spec.remote, &mut adapter, &local)
    } else {
        (&mut adapter, &local, &mut remote, &spec.remote)
    };
    fetch(src, temp.path(), from, &r.branch)?;
    let push = prepare(dst).args(["push", "--atomic"]);
    if spec.force {
        push.arg("--force");
    }
    if spec.prune {
        push.arg("--prune");
    }
    if spec.dry_run {
        push.args(["--dry-run", "--porcelain"]);
    }
    push.args(["--", to]).args(REFS);
    if spec.dry_run {
        return preview(cx, push, temp.path());
    }
    execute(push, temp.path(), "push")
}
pub(super) async fn run(cx: &mut Client, spec: Mirror) -> Result<()> {
    ensure!(
        spec.dry_run || spec.yes || !(spec.force || spec.prune),
        "覆盖或删除引用需要 --yes"
    );
    external(&spec.remote)?;
    let repo = cx.repository(cx.repo(None)?).await?;
    if spec.dry_run {
        return sync(cx, &repo, &spec);
    }
    let mut state = State::open(
        spec.state.clone().context("镜像同步需要 --state")?,
        &[
            "mirror",
            &cx.session.server.host,
            &repo.id,
            &spec.direction,
            &spec.remote,
        ],
    )?;
    loop {
        for retry in 0..=spec.retries {
            if retry > 0 {
                state::backoff(retry - 1).await;
            }
            let result = sync(cx, &repo, &spec);
            state.record(cx, None, retry + 1, &result)?;
            if result.is_ok() {
                break;
            }
            if retry == spec.retries && spec.interval.is_none() {
                return result;
            }
        }
        let Some(seconds) = spec.interval else {
            return Ok(());
        };
        tokio::time::sleep(Duration::from_secs(seconds)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_external_commands_and_embedded_credentials() {
        for value in [
            "ext::example",
            "--exec=malicious",
            "opengit://localhost:1234/repo",
            "https://u:p@example.com/repo",
            "https://example.com/repo?key=foo",
            "/invalid\npath",
            "http://localhost/a",
        ] {
            assert!(external(value).is_err());
        }
        for value in [
            "/tmp/fixtures",
            "ssh://git@example.org/org/name",
            "https://example.org/org/name.git",
        ] {
            assert!(external(value).is_ok());
        }
    }
}
