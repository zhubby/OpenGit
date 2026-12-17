// [INPUT]: 受信 Git 客户端、外部仓库地址、导入清单与 gRPC 服务端能力
// [OUTPUT]: 私有空仓库导入与重试、分支和标签及 notes 镜像、协作元数据导出
// [POS]: 外部传输仅在客户端执行，使用独立临时裸仓库隔离外部和本机凭证
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{state::State, *};
use opengit_remote::client::git_command;
use serde::Deserialize;
use std::{
    fs,
    path::Path,
    process::{Command as Git, Stdio},
    time::Duration,
};

#[derive(Args, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Import {
    /// 通过 HTTPS、SSH 或本机绝对路径读取 Git 仓库
    source: String,
    /// OpenGit 仓库名或 owner/name。默认新建，--resume 使用已有空仓库
    name: String,
    /// 上游默认分支
    #[arg(long)]
    branch: Option<String>,
    /// 重试首次推送。仅允许默认分支一致的私有空仓库
    #[arg(long)]
    #[serde(default)]
    resume: bool,
}
#[derive(Args)]
pub(super) struct Mirror {
    #[arg(value_parser=["pull","push"])]
    direction: String,
    remote: String,
    #[arg(long)]
    state: PathBuf,
    /// 每轮完成后等待的秒数。省略时只运行一轮
    #[arg(long,value_parser=clap::value_parser!(u64).range(1..=86400))]
    interval: Option<u64>,
    #[arg(long,default_value_t=2,value_parser=clap::value_parser!(u8).range(0..=10))]
    retries: u8,
    /// 允许覆盖非快进更新
    #[arg(long, requires = "yes")]
    force: bool,
    /// 允许删除源仓库没有的分支、标签和 notes
    #[arg(long, requires = "yes")]
    prune: bool,
    #[arg(long)]
    yes: bool,
}

fn external(url: &str) -> Result<Git> {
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
    cmd.env("GIT_ALLOW_PROTOCOL", protocol)
        .env_remove("OPENGIT_CONFIG_DIR");
    Ok(cmd)
}
const REFS: [&str; 3] = [
    "refs/heads/*:refs/heads/*",
    "refs/tags/*:refs/tags/*",
    "refs/notes/*:refs/notes/*",
];

fn sandbox<'a>(cmd: &'a mut Git, dir: &Path) -> &'a mut Git {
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
fn prepare(cmd: &mut Git) -> &mut Git {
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
        prepare(&mut git_command()).args(["init", "--bare", "--quiet", "--initial-branch", branch]),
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

enum Push<'a> {
    Import { version: i64 },
    Mirror(&'a Mirror),
}

fn push(cmd: &mut Git, dir: &Path, url: &str, mode: Push<'_>) -> Result<()> {
    let cmd = prepare(cmd).args(["push", "--atomic"]);
    match mode {
        Push::Import { version } => {
            cmd.arg("--push-option")
                .arg(format!("opengit.import-empty={version}"));
        }
        Push::Mirror(spec) => {
            if spec.force {
                cmd.arg("--force");
            }
            if spec.prune {
                cmd.arg("--prune");
            }
        }
    }
    execute(cmd.args(["--", url]).args(REFS), dir, "push")
}

fn local(cx: &Client, repo: &Repository) -> String {
    format!("opengit://{}/{}", cx.session.server.host, repo.id)
}

async fn resume_target(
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
    push(
        &mut repo::adapter(cx)?,
        temp.path(),
        &local(cx, &r),
        Push::Import { version: r.version },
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
    ensure!(!output.try_exists()?, "目标目录已存在");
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
    push(dst, temp.path(), to, Push::Mirror(spec))
}
pub(super) async fn run(cx: &mut Client, spec: Mirror) -> Result<()> {
    external(&spec.remote)?;
    let repo = cx.repository(cx.repo(None)?).await?;
    let mut state = State::open(
        spec.state.clone(),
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
