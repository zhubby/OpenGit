// [INPUT]: OGIT 基线、含 Webhook、随机头像、账号邮箱、邮箱配置、组织通知、本人语言偏好、账号密码、站点身份映射、项目、查询、知识协作、历史导入和搜索索引的顺序 SQL 与数据卷身份
// [OUTPUT]: 同一事务内的初始化、升级与历史摘要校验，PostgreSQL 迁移独立设置语句时限
// [POS]: 启动、离线维护和恢复在业务写入之前调用
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::{Connection, Repository, ensure, hash, id, jsons, now, params, setting};
use anyhow::{Context, Result};
use std::{fs, path::Path};

pub(crate) const STEPS: &[&str] = &[
    include_str!("002.sql"),
    include_str!("lfs.sql"),
    include_str!("policy.sql"),
    include_str!("collaboration.sql"),
    include_str!("projects.sql"),
    include_str!("saved.sql"),
    include_str!("forum.sql"),
    include_str!("wiki.sql"),
    include_str!("snippets.sql"),
    include_str!("history.sql"),
    include_str!("queue.sql"),
    include_str!("passwords.sql"),
    include_str!("user_preferences.sql"),
    include_str!("webhooks.sql"),
    include_str!("path_rules.sql"),
    include_str!("path_rules_effect.sql"),
    include_str!("platform_tasks.sql"),
    include_str!("platform_tasks_lease.sql"),
    include_str!("platform_tasks_schedule.sql"),
    include_str!("account_mail.sql"),
    include_str!("org_notifications.sql"),
    include_str!("personal_profile.sql"),
    include_str!("search_index.sql"),
    include_str!("search_index_knowledge.sql"),
    include_str!("search_index_symbols.sql"),
    include_str!("visibility.sql"),
    include_str!("org_profile.sql"),
    include_str!("account_emails.sql"),
    include_str!("registration.sql"),
    include_str!("two_factor.sql"),
    include_str!("account_security.sql"),
    include_str!("issue_attachments.sql"),
    include_str!("mapped_users.sql"),
    include_str!("snippets_cleanup.sql"),
    include_str!("site_integrations.sql"),
];
pub(crate) const CURRENT: i64 = STEPS.len() as i64 + 1;
fn baseline(db: &Connection) -> &'static str {
    db.dialect(include_str!("schema.sql"), include_str!("postgres.sql"))
}

fn write_volume_marker(root: &Path, volume: &str) -> Result<()> {
    let marker = root.join("postgres.id");
    if marker.try_exists()? {
        ensure!(
            fs::read_to_string(&marker)? == volume,
            "database and data volume mismatch"
        );
        return Ok(());
    }
    let temporary = root.join("postgres.id.tmp");
    if temporary.try_exists()? {
        ensure!(
            fs::read_to_string(&temporary)? == volume,
            "database and data volume mismatch"
        );
    } else {
        let mut file = fs::File::create_new(&temporary)?;
        use std::io::Write;
        file.write_all(volume.as_bytes())?;
        file.sync_all()?;
    }
    fs::rename(temporary, marker)?;
    Ok(())
}

fn version(db: &Connection) -> Result<i64> {
    if db.postgres() {
        ensure!(
            setting(db, "application")? == "OGIT",
            "unsupported OpenGit database format"
        );
        return Ok(setting(db, "version")?.parse()?);
    }
    let app: i64 = db.query_row("PRAGMA application_id", [], |r| r.get(0))?;
    ensure!(
        app == i64::from(u32::from_be_bytes(*b"OGIT")),
        "unsupported OpenGit database format"
    );
    db.query_row("PRAGMA user_version", [], |r| r.get(0))
}

fn migrate_visibility(db: &Connection) -> Result<()> {
    let rows = db.rows("SELECT id,body FROM repos", [], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for (id, body) in rows {
        let mut value: serde_json::Value = serde_json::from_str(&body)?;
        let object = value
            .as_object_mut()
            .context("repository body must be an object")?;
        let had_public = object.contains_key("public");
        let old = object.remove("internal");
        let had_legacy = old.is_some();
        if !had_public {
            object.insert(
                "public".into(),
                old.unwrap_or(serde_json::Value::Bool(false)),
            );
        }
        if had_legacy || !had_public {
            db.execute(
                "UPDATE repos SET body=? WHERE id=?",
                params![serde_json::to_string(&value)?, id],
            )?;
        }
    }
    Ok(())
}

fn backfill(root: &Path, db: &Connection) -> Result<()> {
    for repo in jsons::<Repository, _>(db, "SELECT body FROM repos", [])? {
        let dir = root.join("repos").join(&repo.id);
        let bare = git2::Repository::open_bare(&dir)?;
        let refs = opengit_git_storage::refs(&bare, false)?;
        let c = crate::store::auth(db, root, "")?;
        for item in
            jsons::<crate::store::Item, _>(db, "SELECT body FROM items WHERE repo=?", [&repo.id])?
        {
            if item.kind != "mr" {
                continue;
            }
            if let (Some(head), Some(base)) = (
                refs.get(&format!("refs/heads/{}", item.head)),
                refs.get(&format!("refs/heads/{}", item.base)),
            ) {
                match bare.merge_base(*head, *base) {
                    Ok(_) => {
                        crate::merge::record(&c, &repo, &item, head.to_string(), base.to_string())?
                    }
                    Err(e) if e.code() == git2::ErrorCode::NotFound => (),
                    Err(e) => return Err(e.into()),
                }
            }
        }
        let branch = format!("refs/heads/{}", repo.branch);
        let initialized=refs.contains_key(&branch) || db.query_row(db.dialect("SELECT EXISTS(SELECT 1 FROM events WHERE repo=? AND action='push' AND detail ->> 'key'=?)","SELECT EXISTS(SELECT 1 FROM events WHERE repo=? AND action='push' AND detail::jsonb ->> 'key'=?)"),params![repo.id,branch],|row|row.get::<_,bool>(0))?;
        if initialized {
            db.execute(
                "INSERT INTO settings VALUES(?,'1')",
                [&format!("initialized/{}", repo.id)],
            )?;
        }
    }
    Ok(())
}
pub(crate) fn empty_postgres(db: &Connection) -> Result<()> {
    let empty = db.query_row(
        "SELECT NOT EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)",
        [],
        |r| r.get::<_, bool>(0),
    )?;
    ensure!(
        empty,
        "PostgreSQL requires an empty dedicated database for a new volume"
    );
    Ok(())
}
pub(crate) fn prepare(root: &Path, db: &mut Connection, secret: Option<String>) -> Result<()> {
    let marker = root.join("postgres.id");
    let marker_tmp = root.join("postgres.id.tmp");
    let mut marker_after_commit = None;
    if db.postgres() && secret.is_none() {
        let volume = setting(db, "volume")?;
        if marker.try_exists()? {
            ensure!(
                fs::read_to_string(&marker)? == volume,
                "database and data volume mismatch"
            );
        } else if marker_tmp.try_exists()? {
            ensure!(
                fs::read_to_string(&marker_tmp)? == volume,
                "database and data volume mismatch"
            );
            fs::rename(&marker_tmp, &marker)?;
        } else {
            marker_after_commit = Some(volume);
        }
    }
    let tx = db.transaction()?;
    let mut new_volume = None;
    if let Some(secret) = secret {
        if tx.postgres() {
            empty_postgres(&tx)?;
        }
        tx.execute_batch(baseline(&tx))?;
        tx.execute(
            "INSERT INTO settings VALUES('epoch',?),('bootstrap',?)",
            params![id(), secret],
        )?;
        if tx.postgres() {
            let volume = id();
            tx.execute(
                "INSERT INTO settings VALUES('application','OGIT'),('version','1'),('volume',?)",
                [&volume],
            )?;
            new_volume = Some(volume);
        }
    }
    let old = version(&tx)?;
    ensure!(
        (1..=CURRENT).contains(&old),
        "unsupported OpenGit database format {old}"
    );
    if old > 1 {
        let history = tx.rows(
            "SELECT version,checksum FROM schema_migrations ORDER BY version",
            [],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )?;
        ensure!(history.len() as i64 == old, "incomplete migration history");
        for (index, (number, checksum)) in history.into_iter().enumerate() {
            let sql = if index == 0 {
                baseline(&tx)
            } else {
                STEPS[index - 1]
            };
            ensure!(
                number == index as i64 + 1 && checksum == hash(sql),
                "migration {number} checksum mismatch"
            );
        }
    }
    // 格式 35 需要复制搜索文档并重建索引。只在有升级步骤的事务内延长语句时限。
    if tx.postgres() && old < CURRENT {
        tx.execute_batch("SET LOCAL statement_timeout = '15min'")?;
    }
    for (idx, step) in STEPS.iter().enumerate() {
        let next = idx as i64 + 2;
        if next <= old {
            continue;
        }
        tx.execute_batch(step)
            .with_context(|| format!("migration {next}"))?;
        if next == 2 {
            tx.execute(
                "INSERT INTO schema_migrations VALUES(1,?,?)",
                params![hash(baseline(&tx)), now()],
            )?;
            backfill(root, &tx)?;
        }
        if next == 27 {
            migrate_visibility(&tx)?;
        }
        if next == 29 {
            crate::account_email::backfill(&tx)?;
        }
        tx.execute(
            "INSERT INTO schema_migrations VALUES(?,?,?)",
            params![next, hash(step), now()],
        )?;
        if tx.postgres() {
            tx.execute(
                "UPDATE settings SET value=? WHERE key='version'",
                [&next.to_string()],
            )?;
        } else {
            tx.execute_batch(&format!("PRAGMA user_version={next}"))?;
        }
    }
    ensure!(version(&tx)? == CURRENT, "schema version mismatch");
    let volume = new_volume;
    tx.commit()?;
    if let Some(volume) = volume {
        write_volume_marker(root, &volume)?;
    }
    if let Some(volume) = marker_after_commit {
        write_volume_marker(root, &volume)?;
    }
    if !db.postgres() {
        db.execute_batch("PRAGMA journal_mode=WAL")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visibility_migration_reuses_the_legacy_bool_and_removes_legacy_key() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES('alice','user')",
            [],
        )?;
        db.execute(
            "INSERT INTO repos(id,owner,name,body) VALUES(?,?,?,?), (?,?,?,?)",
            params![
                "legacy-public",
                "alice",
                "public",
                r#"{"internal":true}"#,
                "legacy-private",
                "alice",
                "private",
                r#"{"internal":false}"#,
            ],
        )?;
        migrate_visibility(&db)?;
        let rows = db.rows("SELECT id,body FROM repos ORDER BY id", [], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let values = rows
            .into_iter()
            .map(|(id, body)| Ok((id, serde_json::from_str::<serde_json::Value>(&body)?)))
            .collect::<Result<Vec<_>>>()?;
        assert_eq!(values[0].1["public"], serde_json::Value::Bool(false));
        assert_eq!(values[1].1["public"], serde_json::Value::Bool(true));
        assert!(
            values
                .iter()
                .all(|(_, value)| value.get("internal").is_none())
        );
        Ok(())
    }

    #[test]
    fn site_cutover_removes_repo_mappings_and_credentials_only() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        prepare(root.path(), &mut db, Some(id()))?;
        db.execute_batch(
            "DROP INDEX site_token_expiry;
             DROP TABLE site_user_tokens;
             DROP TABLE site_project_members;
             DROP TABLE site_projects;
             DROP TABLE site_accounts;
             DROP TABLE site_user_mappings;
             DROP TABLE site_integrations;
             DELETE FROM schema_migrations WHERE version=36;
             PRAGMA user_version=35;",
        )?;
        db.execute_batch(include_str!("mapped_users.sql"))?;
        db.execute_batch(
            "INSERT INTO principals(name,kind) VALUES('alice','user'),('bob','user');
             INSERT INTO repos(id,owner,name,body) VALUES('repo','alice','demo','{}');
             INSERT INTO grants VALUES('repo','bob','',3);
             INSERT INTO tokens(id,digest,login,repo,role,expires,service,name) VALUES
             ('native','na','bob','',5,600,FALSE,'native'),
             ('delegate','da','alice','repo',1,600,TRUE,'issuer'),
             ('mapped:one','ma','bob','repo',3,600,FALSE,'mapped');
             INSERT INTO token_scopes VALUES('delegate','identity:delegate,code:read');
             INSERT INTO mapped_users VALUES('m','alice','repo','alice','source','user','bob','confirmed');
             INSERT INTO mapped_tokens VALUES('mapped:one','delegate','m');
             INSERT INTO provisioned_users VALUES('subject','bob');"
        )?;
        for _ in 0..2 {
            prepare(root.path(), &mut db, None)?;
            assert_eq!(version(&db)?, CURRENT);
            for (sql, expected) in [
                ("SELECT count(*) FROM tokens", 1),
                ("SELECT count(*) FROM tokens WHERE id='native'", 1),
                (
                    "SELECT count(*) FROM principals WHERE name IN ('alice','bob')",
                    2,
                ),
                (
                    "SELECT count(*) FROM grants WHERE login='bob' AND role=3",
                    1,
                ),
                ("SELECT count(*) FROM site_user_mappings", 0),
                ("SELECT count(*) FROM site_accounts", 0),
                (
                    "SELECT count(*) FROM sqlite_master WHERE name IN ('mapped_users','mapped_tokens','provisioned_users','mapped_token_expiry')",
                    0,
                ),
            ] {
                assert_eq!(
                    db.query_row(sql, [], |r| r.get::<_, i64>(0))?,
                    expected,
                    "{sql}"
                );
            }
        }
        Ok(())
    }

    #[test]
    fn snippets_cleanup_removes_legacy_tables_and_search_documents() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES('alice','user')",
            [],
        )?;
        db.execute(
            "INSERT INTO repos(id,owner,name,body) VALUES('repo','alice','demo','{}')",
            [],
        )?;

        // Recreate a format-34 shape with the historical tables and the v25
        // search constraint, then rerun only the appended migration.
        db.execute_batch(
            "DROP INDEX IF EXISTS search_documents_blob;
             DROP INDEX search_documents_lookup;
             DROP TABLE search_documents;
             CREATE TABLE search_documents(
                 repo TEXT NOT NULL REFERENCES repos ON DELETE CASCADE,
                 revision TEXT NOT NULL,
                 kind TEXT NOT NULL CHECK(kind IN ('repository','code','issue','merge_request','release','wiki','snippet')),
                 path TEXT NOT NULL DEFAULT '', number BIGINT NOT NULL DEFAULT 0,
                 oid TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
                 summary TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '',
                 updated BIGINT NOT NULL DEFAULT 0,
                 PRIMARY KEY(repo,revision,kind,path,number,oid)
             );
             CREATE INDEX search_documents_lookup ON search_documents(kind,repo,revision,updated,path,number);
             CREATE TABLE snippets(id TEXT PRIMARY KEY,repo TEXT,owner TEXT,version BIGINT,created BIGINT);
             CREATE TABLE snippet_versions(snippet TEXT NOT NULL REFERENCES snippets(id) ON DELETE CASCADE,version BIGINT NOT NULL,title TEXT NOT NULL,editor TEXT NOT NULL,updated BIGINT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(snippet,version));
             INSERT INTO snippets VALUES('s','repo','alice',1,1);
             INSERT INTO snippet_versions VALUES('s',1,'old','alice',1,'legacy');
             INSERT INTO search_documents(repo,revision,kind,path,number,oid,title,summary,content,updated)
                 VALUES('repo','HEAD','snippet','',0,'','old','','legacy',1);
             DROP INDEX site_token_expiry; DROP TABLE site_user_tokens;
             DROP TABLE site_project_members; DROP TABLE site_projects;
             DROP TABLE site_accounts;
             DROP TABLE site_user_mappings;
             DROP TABLE site_integrations;
             DELETE FROM schema_migrations WHERE version>=35;
             PRAGMA user_version=34;",
        )?;

        db.execute_batch(include_str!("mapped_users.sql"))?;
        prepare(root.path(), &mut db, None)?;
        for table in ["snippets", "snippet_versions"] {
            assert!(!db.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
                [&table],
                |row| row.get::<_, bool>(0),
            )?);
        }
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM search_documents WHERE kind='snippet'",
                [],
                |row| row.get::<_, i64>(0),
            )?,
            0
        );
        assert!(
            db.execute(
                "INSERT INTO search_documents(repo,revision,kind) VALUES('repo','HEAD','snippet')",
                [],
            )
            .is_err()
        );
        assert_eq!(version(&db)?, CURRENT);
        Ok(())
    }
}
