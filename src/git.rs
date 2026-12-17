// [INPUT]: 经过授权的仓库、Git 可执行文件及本地写入日志
// [OUTPUT]: 受限命令、接收钩子、引用更新和崩溃核对
// [POS]: 所有路径从不可变 ID 派生，写入前记录引用旧值与新值
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
};
pub const ZERO: &str = "0000000000000000000000000000000000000000";
pub fn path(c: &Ctx, r: &Repository) -> PathBuf {
    c.root.join("repos").join(&r.id)
}
pub fn cmd(dir: &Path) -> Command {
    let mut p = Command::new("git");
    p.current_dir(dir)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("LC_ALL", "C")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "gc.auto=0",
            "-c",
            "pack.threads=1",
            "-c",
            "pack.windowMemory=32m",
            "-c",
            "transfer.hideRefs=refs/odyssey/",
            "-c",
            "user.name=Odyssey",
            "-c",
            "user.email=git@odyssey.invalid",
        ]);
    p
}
pub fn output(p: &mut Command, input: &[u8]) -> R<String> {
    let mut child = p
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()?;
    child.stdin.take().unwrap().write_all(input)?;
    let result = child.wait_with_output()?;
    ensure!(result.status.success(), blocked("git operation rejected"));
    Ok(String::from_utf8(result.stdout)?.trim().to_string())
}
pub fn run(dir: &Path, args: &[&str]) -> R<String> {
    output(cmd(dir).args(args), &[])
}
pub fn reference(s: &str) -> R<()> {
    ensure!(
        (s.starts_with("refs/heads/") || s.starts_with("refs/tags/"))
            && s.len() < 512
            && !s.contains('\0')
            && cmd(Path::new("."))
                .args(["check-ref-format", s])
                .status()?
                .success(),
        bad("invalid ref")
    );
    Ok(())
}
pub fn init(c: &Ctx, r: &Repository, readme: bool) -> R<()> {
    let tmp = tempfile::tempdir_in(c.root.join("tmp"))?;
    let dir = tmp.path();
    run(
        dir,
        &[
            "init",
            "--bare",
            "--object-format=sha1",
            "--initial-branch",
            &r.branch,
        ],
    )?;
    if readme {
        let blob = output(
            cmd(dir).args(["hash-object", "-w", "--stdin"]),
            format!("# {}\n", r.name).as_bytes(),
        )?;
        let tree = output(
            cmd(dir).arg("mktree"),
            format!("100644 blob {blob}\tREADME.md\n").as_bytes(),
        )?;
        let commit = run(dir, &["commit-tree", &tree, "-m", "Initialize"])?;
        run(dir, &["update-ref", "HEAD", &commit])?;
    }
    fs::rename(dir, path(c, r))?;
    Ok(())
}
pub fn oid(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
pub fn exact(dir: &Path, key: &str) -> R<String> {
    reference(key)?;
    run(dir, &["show-ref", "--verify", "--hash", key]).map_err(|_| absent())
}
fn recovery_oid(dir: &Path, key: &str) -> R<String> {
    reference(key)?;
    // 仅退出码 1 表示引用不存在。仓库不可读时必须保留未决日志。
    match cmd(dir)
        .args(["show-ref", "--verify", "--quiet", key])
        .status()?
        .code()
    {
        Some(0) => run(dir, &["show-ref", "--verify", "--hash", key]),
        Some(1) => Ok(ZERO.into()),
        _ => Err(blocked("cannot verify pending ref")),
    }
}
pub fn resolve(dir: &Path, rev: &str) -> R<String> {
    if oid(rev) {
        let refs = run(
            dir,
            &[
                "for-each-ref",
                "--count=1",
                "--format=%(refname)",
                &format!("--contains={rev}"),
                "refs/heads",
                "refs/tags",
                "refs/odyssey/mr",
            ],
        )
        .map_err(|_| absent())?;
        ensure!(!refs.is_empty(), absent());
        return run(
            dir,
            &["rev-parse", "--verify", &format!("{rev}^{{commit}}")],
        );
    }
    let rev = if rev.is_empty() || rev == "HEAD" {
        run(dir, &["symbolic-ref", "HEAD"])?
    } else if rev.starts_with("refs/") {
        rev.into()
    } else {
        let branch = format!("refs/heads/{rev}");
        reference(&branch)?;
        if exact(dir, &branch).is_ok() {
            branch
        } else {
            format!("refs/tags/{rev}")
        }
    };
    reference(&rev)?;
    run(
        dir,
        &["rev-parse", "--verify", &format!("{rev}^{{commit}}")],
    )
    .map_err(|_| absent())
}
#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct Change {
    pub key: String,
    pub old: String,
    pub new: String,
}
#[derive(serde::Serialize, serde::Deserialize)]
struct Pending {
    uid: String,
    actor: String,
    changes: Vec<Change>,
    merge: i64,
}
fn intent(c: &Ctx, r: &Repository, changes: Vec<Change>, merge: i64) -> R<()> {
    let mut f = tempfile::NamedTempFile::new_in(c.root.join("tmp"))?;
    serde_json::to_writer(
        &mut f,
        &Pending {
            uid: id(),
            actor: c.user.clone(),
            changes,
            merge,
        },
    )?;
    f.as_file().sync_all()?;
    f.persist_noclobber(c.root.join("pending").join(&r.id))?;
    Ok(())
}
pub fn policy(c: &Ctx, r: &Repository, v: &Change) -> R<()> {
    reference(&v.key)?;
    ensure!(oid(&v.old) && oid(&v.new), bad("oid"));
    let rules = r.rules.as_ref().unwrap();
    if let Some(tag) = v.key.strip_prefix("refs/tags/") {
        ensure!(!rules.protect_tags || r.role >= 4, denied());
        let published:bool=c.db.query_row("SELECT EXISTS(SELECT 1 FROM releases WHERE repo=? AND tag=? AND json_extract(body,'$.published')>0)",params![r.id,tag],|row|row.get(0))?;
        ensure!(!published, blocked("released tag"));
    } else if v.key == format!("refs/heads/{}", r.branch) {
        ensure!(v.new != ZERO, blocked("default branch"));
        if v.old != ZERO {
            ensure!(!rules.require_mr, blocked("merge request required"));
            // 接收钩子必须保留 Git 隔离区，才能读取刚上传的对象。
            let mut p = cmd(&path(c, r));
            for k in ["GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"] {
                if let Some(val) = std::env::var_os(k) {
                    p.env(k, val);
                }
            }
            ensure!(
                p.args(["merge-base", "--is-ancestor", &v.old, &v.new])
                    .stderr(Stdio::null())
                    .status()?
                    .success(),
                blocked("non fast-forward")
            );
        }
    }
    Ok(())
}
pub fn update(
    c: &Ctx,
    r: &Repository,
    v: Change,
    merge: i64,
    verify: Option<(&str, &str)>,
) -> R<()> {
    c.writable(&r.id)?;
    if merge == 0 {
        policy(c, r, &v)?;
    }
    let dir = path(c, r);
    let mut ops = String::new();
    if let Some((key, expected)) = verify {
        reference(key)?;
        ensure!(oid(expected), bad("head"));
        ops.push_str(&format!("verify {key} {expected}\n"));
    }
    ops.push_str(&format!("update {} {} {}\n", v.key, v.new, v.old));
    intent(c, r, vec![v], merge)?;
    if output(cmd(&dir).args(["update-ref", "--stdin"]), ops.as_bytes()).is_err() {
        fs::remove_file(c.root.join("pending").join(&r.id))?;
        return Err(stale());
    }
    finish(c, r)
}
pub fn finish(c: &Ctx, r: &Repository) -> R<()> {
    let file = c.root.join("pending").join(&r.id);
    if !file.exists() {
        return Ok(());
    }
    let p: Pending = serde_json::from_reader(fs::File::open(file)?)?;
    if c.db.execute(
        "INSERT OR IGNORE INTO settings VALUES(?, 'done')",
        [format!("op/{}", p.uid)],
    )? == 1
    {
        let actor = Ctx {
            user: p.actor,
            ..auth(c.db, c.root, "")?
        };
        for change in p.changes {
            let actual = recovery_oid(&path(c, r), &change.key)?;
            if actual == change.new {
                actor.event(&r.id, "push", &encode(&change)?, 0)?;
                if p.merge > 0 {
                    crate::merge::complete(&actor, r, p.merge, &actual)?;
                }
            } else {
                ensure!(actual == change.old, blocked("ambiguous ref"));
            }
        }
    }
    *c.journal.borrow_mut() = r.id.clone();
    Ok(())
}
pub fn recover(root: &Path, db: &mut Connection) -> R<()> {
    for entry in fs::read_dir(root.join("pending"))? {
        let file = entry?.path();
        let key = file.file_name().unwrap().to_string_lossy();
        let tx = db.transaction()?;
        let c = auth(&tx, root, "")?;
        let r = c.lookup(&key)?;
        finish(&c, &r)?;
        drop(c);
        tx.commit()?;
        fs::remove_file(file)?;
    }
    Ok(())
}
pub fn hook() -> R<()> {
    let root = PathBuf::from(std::env::var("ODY_ROOT")?);
    let mut batch = String::new();
    std::io::stdin()
        .take(1024 * 1024)
        .read_to_string(&mut batch)?;
    ensure!(batch.len() < 1024 * 1024, full());
    // 引用落盘前再次鉴权。短写事务把撤权与意图持久化排序。
    let mut db = connect(&root)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let c = auth(&tx, &root, &std::env::var("ODY_DIGEST")?)?;
    let r = c.repo(&std::env::var("ODY_REPO")?, 3)?;
    let mut changes = vec![];
    for line in batch.lines() {
        let fields: Vec<_> = line.split(' ').collect();
        ensure!(fields.len() == 3, bad("ref update"));
        let v = Change {
            old: fields[0].into(),
            new: fields[1].into(),
            key: fields[2].into(),
        };
        policy(&c, &r, &v)?;
        changes.push(v);
    }
    ensure!(crate::maintenance::usage(&c, &r)? <= r.quota, full());
    intent(&c, &r, changes, 0)?;
    drop(c);
    tx.commit()?;
    Ok(())
}

pub fn check_revocation(c: &Ctx, login: &str) -> R<()> {
    for entry in fs::read_dir(c.root.join("pending"))? {
        let f = match fs::File::open(entry?.path()) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        let p: Pending = serde_json::from_reader(f)?;
        ensure!(p.actor != login, Status::aborted("retry after ref update"));
    }
    Ok(())
}
