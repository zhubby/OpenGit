// [INPUT]: 独占实例的元数据库、快照目录
// [OUTPUT]: 含 WAL 的 SQLite 副本和含站点账号映射和项目授权、账号邮箱、头像、个人资料、置顶仓库、主页布局、邮箱偏好、组织通知、发信配置、Webhook 配置与投递、本人语言偏好、密码摘要、项目、查询、讨论、Issue/评论附件、Wiki 和历史映射的跨引擎数据
// [POS]: 与整库和单仓恢复共用固定表清单与跨引擎字段转换，便携副本清除资源文件存储配置和位置
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    database::{Connection, postgres_url},
    migrations,
    store::{hash, id, setting},
};
use anyhow::{Result, ensure};
use std::{fs, path::Path};

// 固定表名和字段清单，禁止从备份内容构造标识符。
const TABLES: &[(&str, &str)] = &[
    ("settings", "key,value"),
    ("principals", "name,kind,display,admin,disabled"),
    ("account_emails", "login,email,placeholder,verified"),
    (
        "registration_settings",
        "id,mode,require_email_verify,updated_at,updated_by,version",
    ),
    ("user_preferences", "login,language"),
    ("user_avatars", "login,seed"),
    (
        "user_profiles",
        "login,bio,status,status_expires,website,version,updated",
    ),
    (
        "home_layout_preferences",
        "login,version,block_order,updated",
    ),
    ("organization_profiles", "name,avatar_seed"),
    ("email_preferences", "login,email,enabled,verified"),
    (
        "mail_settings",
        "id,enabled,host,port,security,username,sender,sealed",
    ),
    ("passwords", "login,salt,digest,rounds,updated"),
    ("saved_searches", "login,name,body,version,updated"),
    ("invitations", "login,digest,expires"),
    (
        "tokens",
        "id,digest,login,repo,role,expires,service,name,last_used",
    ),
    ("members", "org,login,team,role"),
    ("org_notification_settings", "org,email_enabled"),
    ("repos", "rowid,id,owner,name,body"),
    ("pinned_repositories", "login,repo,position"),
    ("site_integrations", "id"),
    (
        "site_user_mappings",
        "id,integration_id,user_id,login,match_type",
    ),
    ("site_accounts", "integration_id,user_id,login"),
    ("site_projects", "repo,integration_id"),
    ("site_project_members", "mapping,repo,role"),
    ("paths", "path,id"),
    ("grants", "repo,login,team,role"),
    ("path_rules", "repo,pattern,subject,action,effect,priority"),
    ("events", "id,repo,actor,action,detail,number,created"),
    ("webhooks", "id,repo,url,sealed,actions,active,version"),
    (
        "webhook_deliveries",
        "hook,event,attempts,http_status,updated,retry_at,error",
    ),
    ("requests", "actor,method,key,digest,repo,result"),
    ("items", "rowid,repo,number,body"),
    ("search", "repo,number,content"),
    ("metadata", "rowid,repo,kind,name,body"),
    ("comments", "id,repo,number,body"),
    ("reviews", "rowid,repo,number,body"),
    ("checks", "rowid,repo,oid,issuer,name,body"),
    ("releases", "rowid,repo,tag,body"),
    ("assets", "rowid,id,repo,tag,name,body"),
    (
        "issue_attachments",
        "id,repo,number,comment,name,size,sha256,content_type,author,created",
    ),
    ("prefs", "repo,login,star,watch,mute"),
    ("inbox", "login,event,seen"),
    ("ssh_keys", "id,login,fingerprint,title,public_key,created"),
    ("lfs_objects", "repo,oid,size"),
    ("ref_rules", "repo,pattern,body"),
    ("ssh_policy", "id,repo,writable,expires,last_used"),
    ("forks", "repo,upstream"),
    ("merge_queue", "repo,number,token,method,head,created"),
    (
        "merge_queue_backoff",
        "repo,number,created,failures,reason,retry_at",
    ),
    ("recycle", "repo,name,oid,expires"),
    ("issue_links", "repo,number,relation,target,other"),
    ("assignees", "repo,number,login"),
    ("token_scopes", "id,scopes"),
    ("nested_teams", "org,parent,child"),
    ("org_defaults", "org,role"),
    ("audit_log", "id,actor,action,repo,created"),
    ("mr_versions", "repo,number,version,head,base,ancestor"),
    (
        "projects",
        "id,seq,owner,name,description,closed,version,created,updated",
    ),
    ("project_columns", "project,id,name,position"),
    ("project_iterations", "project,id,name,starts,ends,version"),
    (
        "project_items",
        "project,id,repo,number,column_id,iteration_id,position,note",
    ),
    ("forum_categories", "repo,name"),
    (
        "forum_topics",
        "repo,id,category,title,body,author,closed,answer,version,created,updated",
    ),
    (
        "forum_replies",
        "repo,topic,id,reply_to,body,author,version,created,updated",
    ),
    (
        "wiki_revisions",
        "repo,path,version,seq,title,body,author,updated,action,source_version",
    ),
    (
        "history_mappings",
        "repo,seq,source,kind,external_id,original_number,digest,body",
    ),
];

fn has_table(db: &Connection, table: &str) -> Result<bool> {
    db.query_row(
        db.dialect(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
            "SELECT to_regclass(?) IS NOT NULL",
        ),
        [&table],
        |row| row.get(0),
    )
}

fn transfer(src: &Connection, dst: &Connection) -> Result<()> {
    for &(table, columns) in TABLES {
        if !has_table(src, table)? {
            continue;
        }
        transfer_table(src, dst, table, columns, None)?;
    }
    Ok(())
}

pub(crate) fn restore_content(src: &Connection, dst: &Connection, repo: &str) -> Result<()> {
    // 实例身份、访问策略、检查、任务、审计和跨仓引用不跟随仓库回滚。
    for &(table, columns) in TABLES {
        if !has_table(src, table)? {
            continue;
        }
        let predicate = match table {
            "items" | "search" | "metadata" | "comments" | "reviews" | "releases" | "assets"
            | "issue_attachments" | "lfs_objects" | "recycle" | "assignees" | "mr_versions"
            | "forum_categories" | "forum_topics" | "forum_replies" | "wiki_revisions"
            | "history_mappings" => "repo=?1",
            "issue_links" => "repo=?1 AND target=?1",
            _ => continue,
        };
        // SQLite 可能已将释放的内部 rowid 分配给其他仓库。评审 ID 被历史映射引用，必须保留。
        let columns = if table == "reviews" {
            columns
        } else {
            columns.strip_prefix("rowid,").unwrap_or(columns)
        };
        transfer_table(src, dst, table, columns, Some((predicate, repo)))?;
    }
    Ok(())
}

fn transfer_table(
    src: &Connection,
    dst: &Connection,
    table: &str,
    columns: &str,
    scope: Option<(&str, &str)>,
) -> Result<()> {
    // Migrations create one default registration policy before a portable
    // snapshot is imported. Replace that seed row with the source policy.
    if scope.is_none() && table == "registration_settings" {
        dst.execute("DELETE FROM registration_settings", [])?;
    }
    let mut offset = 0_i64;
    let mut fields = Vec::new();
    let mut values = Vec::new();
    for (n, key) in columns.split(',').enumerate() {
        let value = format!("?1::jsonb->>{n}");
        let (field, expr) = match key {
            "result" => (format!("hex({key})"), format!("decode({value},'hex')")),
            "admin"
            | "disabled"
            | "service"
            | "star"
            | "watch"
            | "mute"
            | "seen"
            | "closed"
            | "placeholder"
            | "enabled"
            | "verified"
            | "active"
            | "email_enabled"
            | "require_email_verify" => (key.into(), format!("({value})::boolean")),
            "size" | "writable" | "other" | "number" | "comment" | "rowid" | "event"
            | "created" | "expires" | "status_expires" | "last_used" | "version" | "column_id"
            | "position" | "seq" | "updated" | "updated_at" | "starts" | "ends"
            | "iteration_id" | "topic" | "answer" | "reply_to" | "source_version"
            | "original_number" | "failures" | "retry_at" | "rounds" | "port" | "attempts"
            | "http_status" => (key.into(), format!("({value})::bigint")),
            "id" if matches!(
                table,
                "events"
                    | "mail_settings"
                    | "comments"
                    | "project_columns"
                    | "project_items"
                    | "project_iterations"
                    | "forum_topics"
                    | "forum_replies"
                    | "registration_settings"
            ) =>
            {
                (key.into(), format!("({value})::bigint"))
            }
            "role" if table != "members" => (key.into(), format!("({value})::bigint")),
            _ => (key.into(), value),
        };
        fields.push(field);
        values.push(expr);
    }
    let order = if src.postgres() { "ctid" } else { "rowid" };
    let select = if src.postgres() {
        format!(
            "json_build_array({})::text",
            columns.replace(",result", ",encode(result,'hex')")
        )
    } else {
        format!("json_array({})", fields.join(","))
    };
    let read = match scope {
        Some((predicate, _)) => format!(
            "SELECT {select} FROM {table} WHERE {predicate} ORDER BY {order} LIMIT 64 OFFSET ?2"
        ),
        None => format!("SELECT {select} FROM {table} ORDER BY {order} LIMIT 64 OFFSET ?"),
    };
    let insert = if dst.postgres() {
        format!(
            "INSERT INTO {table}({columns}) VALUES({})",
            values.join(",")
        )
    } else {
        let args = columns
            .split(',')
            .enumerate()
            .map(|(i, key)| {
                if key == "result" {
                    format!("unhex(json_extract(?1,'$[{i}]'))")
                } else {
                    format!("json_extract(?1,'$[{i}]')")
                }
            })
            .collect::<Vec<_>>();
        format!("INSERT INTO {table}({columns}) VALUES({})", args.join(","))
    };
    loop {
        let page = match scope {
            Some((_, repo)) => src.rows(&read, [&repo, &offset], |row| row.get::<_, String>(0))?,
            None => src.rows(&read, [&offset], |row| row.get::<_, String>(0))?,
        };
        if page.is_empty() {
            break;
        }
        for row in page {
            dst.execute(&insert, [&row])?;
            offset += 1;
        }
    }
    if scope.is_none() && dst.postgres() {
        for col in ["id", "rowid"] {
            if col == "id" && !matches!(table, "comments" | "events")
                || col == "rowid" && !columns.starts_with("rowid,")
            {
                continue;
            }
            dst.execute_batch(&format!("SELECT setval(pg_get_serial_sequence('{table}','{col}'),coalesce(max({col}),0)+1,false) FROM {table}"))?;
        }
    }
    Ok(())
}

pub(crate) fn save(db: &Connection, path: &Path) -> Result<()> {
    if let Connection::Local(local) = db {
        local.backup(
            rusqlite::MAIN_DB,
            path.join("meta.db"),
            rusqlite::backup::NO_PROGRESS,
        )?;
        // The portable snapshot does not carry the instance-local TOTP key.
        // Remove the encrypted methods and one-time challenges from the copy so
        // restoring it cannot create accounts whose second factor is unusable.
        let copy = Connection::local(path)?;
        crate::object_storage::localize(&copy)?;
        copy.execute_batch(
            "DELETE FROM two_factor_challenges;
             DELETE FROM two_factor_recovery_codes;
             DELETE FROM two_factor_methods;
             DELETE FROM account_email_deliveries;
             DELETE FROM account_email_actions;
             DELETE FROM tokens WHERE substr(id,1,5)='site:';",
        )?;
    } else {
        let mut local = Connection::local(path)?;
        migrations::prepare(path, &mut local, Some(id()))?;
        let tx = local.transaction()?;
        tx.execute("DELETE FROM settings", [])?;
        transfer(db, &tx)?;
        crate::object_storage::localize(&tx)?;
        tx.execute("DELETE FROM tokens WHERE substr(id,1,5)='site:'", [])?;
        tx.execute(
            "DELETE FROM settings WHERE key IN ('volume','application','version')",
            [],
        )?;
        tx.commit()?;
        local.execute_batch("PRAGMA journal_mode=DELETE")?;
    }
    Ok(())
}
pub(crate) fn restore(path: &Path) -> Result<()> {
    if postgres_url()?.is_none() {
        return Ok(());
    }
    let source = Connection::local(path)?;
    let target = tempfile::tempdir_in(path)?;
    let mut db = crate::database::connect(target.path())?;
    ensure!(db.postgres(), "missing PostgreSQL connection");
    let tx = db.transaction()?;
    migrations::empty_postgres(&tx)?;
    tx.execute_batch(include_str!("postgres.sql"))?;
    for step in migrations::STEPS {
        tx.execute_batch(step)?;
    }
    transfer(&source, &tx)?;
    crate::account_email::backfill(&tx)?;
    let volume = id();
    tx.execute(
        "INSERT INTO settings VALUES('application','OGIT'),('version',?),('volume',?)",
        [&migrations::CURRENT.to_string(), &volume],
    )?;
    for (n, step) in std::iter::once(include_str!("postgres.sql"))
        .chain(migrations::STEPS.iter().copied())
        .enumerate()
    {
        tx.execute(
            "INSERT INTO schema_migrations VALUES(?,?,0)",
            [&i64::try_from(n + 1)?, &hash(step)],
        )?;
    }
    ensure!(
        setting(&tx, "epoch")? == setting(&source, "epoch")?,
        "restore failed"
    );
    drop(source);
    let marker = path.join("postgres.id");
    let marker_tmp = path.join("postgres.id.tmp");
    fs::write(&marker_tmp, volume)?;
    tx.commit()?;
    fs::rename(marker_tmp, marker)?;
    fs::remove_file(path.join("meta.db"))?;
    Ok(())
}
