// [INPUT]: 授权仓库、提交和相对路径
// [OUTPUT]: 代码查询、归档流和文件与引用写入
// [POS]: 只从可达提交读取，独立临时索引创建提交
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    git::{self, *},
    store::*,
    transport::*,
};
use std::{io::Read, process::Stdio};
use tokio::io::AsyncReadExt;
fn valid(s: &str) -> R<()> {
    ensure!(
        s.len() <= 4096
            && !s.contains(['\0', '\n', '\r'])
            && s.split('/')
                .all(|p| !matches!(p, "" | "." | "..") && !p.eq_ignore_ascii_case(".git")),
        bad("path")
    );
    Ok(())
}
pub fn read_code(c: &Ctx, x: CodeQuery) -> R<CodeData> {
    let r = c.repo(&x.repo, 1)?;
    let dir = path(c, &r);
    if !x.path.is_empty() {
        valid(&x.path)?;
    }
    let rev = if x.action == "refs" {
        String::new()
    } else {
        resolve(&dir, &x.revision)?
    };
    let mut p = cmd(&dir);
    match x.action.as_str() {
        "refs" => p.args([
            "for-each-ref",
            "--format=%(refname) %(objectname)",
            "refs/heads",
            "refs/tags",
        ]),
        "log" => p.args([
            "log",
            "--format=%H%x09%an%x09%at%x09%s",
            &format!("--max-count={}", limit(x.limit)),
            &format!("--skip={}", x.skip.max(0)),
            &rev,
            "--",
        ]),
        "file" => {
            valid(&x.path)?;
            p.args(["cat-file", "blob", &format!("{rev}:{}", x.path)])
        }
        "security" => {
            let found = ["SECURITY.md", ".github/SECURITY.md", "docs/SECURITY.md"]
                .into_iter()
                .find(|s| run(&dir, &["cat-file", "-e", &format!("{rev}:{s}")]).is_ok())
                .ok_or_else(absent)?;
            p.args(["cat-file", "blob", &format!("{rev}:{found}")])
        }
        "tree" => p.args([
            "ls-tree",
            "-l",
            if x.path.is_empty() {
                rev.clone()
            } else {
                format!("{rev}:{}", x.path)
            }
            .as_str(),
        ]),
        "diff" => p.args([
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            &resolve(&dir, &x.base)?,
            &rev,
            "--",
        ]),
        "blame" => {
            valid(&x.path)?;
            p.args(["blame", "--line-porcelain", &rev, "--", &x.path])
        }
        "search" => {
            ensure!(!x.query.is_empty() && x.query.len() < 512, bad("query"));
            p.args([
                "grep",
                "--threads=1",
                "-I",
                "-n",
                "-F",
                "-e",
                &x.query,
                &rev,
                "--",
            ])
        }
        _ => return Err(bad("code action")),
    };
    if !x.path.is_empty() && matches!(x.action.as_str(), "log" | "diff" | "search") {
        p.arg(&x.path);
    }
    let mut child = p.stderr(Stdio::null()).stdout(Stdio::piped()).spawn()?;
    let mut data = vec![];
    let cap = 2 * 1024 * 1024;
    child
        .stdout
        .take()
        .unwrap()
        .take(cap + 1)
        .read_to_end(&mut data)?;
    let truncated = data.len() > cap as usize;
    if truncated {
        let _ = child.kill();
        data.truncate(cap as usize);
    }
    let status = child.wait()?;
    ensure!(
        status.success() || truncated || (x.action == "search" && status.code() == Some(1)),
        absent()
    );
    Ok(CodeData {
        data,
        truncated,
        oid: rev,
    })
}
pub fn commit_file(c: &Ctx, x: FileChange) -> R<Commit> {
    let r = c.repo(&x.repo, 3)?;
    c.writable(&r.id)?;
    valid(&x.path)?;
    let dir = path(c, &r);
    let key = format!("refs/heads/{}", x.branch);
    reference(&key)?;
    let old = exact(&dir, &key).ok();
    ensure!(old.as_deref().unwrap_or("") == x.expected, stale());
    ensure!(
        !x.message.trim().is_empty() && x.message.len() < 8192,
        bad("message")
    );
    let temp = tempfile::tempdir_in(c.root.join("tmp"))?;
    let idx = temp.path().join("index");
    let index = || {
        let mut p = cmd(&dir);
        p.env("GIT_INDEX_FILE", &idx);
        p
    };
    if let Some(base) = &old {
        output(index().args(["read-tree", base]), &[])?;
    }
    if x.delete {
        run(
            &dir,
            &["cat-file", "-e", &format!("{}:{}", x.expected, x.path)],
        )?;
        output(
            index().args(["update-index", "--force-remove", "--", &x.path]),
            &[],
        )?;
    } else {
        ensure!(
            crate::maintenance::usage(c, &r)? + x.content.len() as i64 <= r.quota,
            full()
        );
        let oid = output(cmd(&dir).args(["hash-object", "-w", "--stdin"]), &x.content)?;
        output(
            index().args([
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("100644,{oid},{}", x.path),
            ]),
            &[],
        )?;
    }
    let tree = output(index().arg("write-tree"), &[])?;
    let mut p = cmd(&dir);
    p.args(["commit-tree", &tree, "-m", &x.message])
        .env("GIT_AUTHOR_NAME", &c.user)
        .env("GIT_AUTHOR_EMAIL", format!("{}@odyssey.invalid", c.user));
    if let Some(base) = &old {
        p.args(["-p", base]);
    }
    let oid = output(&mut p, &[])?;
    git::update(
        c,
        &r,
        Change {
            key,
            old: old.unwrap_or_else(|| ZERO.into()),
            new: oid.clone(),
        },
        0,
        None,
    )?;
    Ok(Commit { oid })
}
pub fn change_ref(c: &Ctx, x: RefChange) -> R<Commit> {
    let r = c.repo(&x.repo, 3)?;
    let dir = path(c, &r);
    let old = if x.expected.is_empty() {
        ZERO.into()
    } else {
        x.expected
    };
    let new = if x.target.is_empty() {
        ensure!(old != ZERO, bad("expected"));
        ZERO.into()
    } else {
        resolve(&dir, &x.target)?
    };
    update(
        c,
        &r,
        Change {
            key: x.name,
            old,
            new: new.clone(),
        },
        0,
        None,
    )?;
    Ok(Commit { oid: new })
}
pub async fn archive(
    app: &App,
    req: Request<CodeQuery>,
) -> Result<Response<Stream<Chunk>>, Status> {
    let digest = bearer(&req)?;
    let x = req.into_inner();
    let (dir, rev, key) = app
        .run(digest.clone(), move |c| {
            let r = c.repo(&x.repo, 1)?;
            let dir = path(c, &r);
            let rev = resolve(&dir, &x.revision)?;
            Ok((dir, rev, r.id))
        })
        .await?;
    let app = app.clone();
    let permit = app
        .streams
        .clone()
        .try_acquire_owned()
        .map_err(|_| full())?;
    Ok(pipe(move |tx| async move {
        let _permit = permit;
        let mut p = cmd(&dir);
        p.args(["archive", "--format=tar", &rev]);
        let mut child = tokio::process::Command::from(p)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let mut out = child.stdout.take().unwrap();
        let mut buf = vec![0; 65536];
        let mut check = std::time::Instant::now();
        loop {
            let n = out.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            if check.elapsed().as_secs() >= 1 {
                guard(&app, &digest, &key).await?;
                check = std::time::Instant::now();
            }
            tx.send(Ok(Chunk {
                data: buf[..n].into(),
                meta: None,
            }))
            .await?;
        }
        ensure!(child.wait().await?.success(), blocked("archive failed"));
        Ok(())
    }))
}
