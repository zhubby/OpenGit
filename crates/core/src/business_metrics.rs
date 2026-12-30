// [INPUT]: 只读快照中的平台任务、Webhook 投递、合并队列退避与 LFS 对象清单
// [OUTPUT]: 固定状态标签的 Prometheus 业务量规，空状态为零，读取失败向上返回
// [POS]: 与 Webhook 历史、合并队列列表共用状态语义，仅向指标采集端提供实例汇总
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use std::fmt::Write as _;

pub(crate) fn business_metrics(c: &Ctx) -> R<String> {
    // 每类状态在数据库内归并。只通过下方固定列表输出标签，不直接插入查询结果。
    let counts = c.db.rows(
        "SELECT 'import_tasks',state,count(*) FROM platform_tasks
           WHERE kind='repository.import' GROUP BY state
         UNION ALL
         SELECT 'webhook_deliveries',
                CASE WHEN attempts=0 THEN 'pending'
                     WHEN retry_at>0 THEN 'retrying'
                     WHEN error='' THEN 'success' ELSE 'failed' END,
                count(*) FROM webhook_deliveries GROUP BY 2
         UNION ALL
         SELECT 'merge_queue_entries',
                CASE WHEN coalesce(b.failures,0)=0 THEN 'queued'
                     WHEN b.retry_at>? THEN 'backoff' ELSE 'retry_due' END,
                count(*) FROM merge_queue q LEFT JOIN merge_queue_backoff b
                  ON b.repo=q.repo AND b.number=q.number AND b.created=q.created
                GROUP BY 2",
        params![now()],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        },
    )?;
    // PostgreSQL 的 SUM(BIGINT) 返回 NUMERIC。字节数与仓库用量接口一样按仓库累计。
    let (objects, bytes): (i64, i64) = c.db.query_row(
        "SELECT count(*),CAST(coalesce(sum(size),0) AS BIGINT) FROM lfs_objects",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let mut output = String::new();
    for (name, help, states) in [
        (
            "import_tasks",
            "Retained repository import tasks by state, including delayed tasks in queued.",
            &["queued", "running", "succeeded", "failed", "cancelled"][..],
        ),
        (
            "webhook_deliveries",
            "Retained webhook deliveries by state.",
            &["pending", "retrying", "success", "failed"],
        ),
        (
            "merge_queue_entries",
            "Current merge queue entries by retry state.",
            &["queued", "backoff", "retry_due"],
        ),
    ] {
        writeln!(output, "# HELP opengit_{name} {help}")?;
        writeln!(output, "# TYPE opengit_{name} gauge")?;
        for &state in states {
            let value = counts
                .iter()
                .find(|(family, label, _)| family == name && label == state)
                .map_or(0, |(_, _, value)| *value);
            writeln!(output, "opengit_{name}{{state=\"{state}\"}} {value}")?;
        }
    }
    for (name, help, value) in [
        (
            "lfs_objects",
            "Registered Git LFS objects counted per repository.",
            objects,
        ),
        (
            "lfs_storage_bytes",
            "Logical size of Git LFS objects summed across repositories.",
            bytes,
        ),
    ] {
        writeln!(output, "# HELP opengit_{name} {help}")?;
        writeln!(output, "# TYPE opengit_{name} gauge")?;
        writeln!(output, "opengit_{name} {value}")?;
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_states_track_retained_records_and_logical_lfs_size() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = connect(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        let tx = db.transaction()?;
        let c = auth(&tx, root.path(), "")?;
        let empty = business_metrics(&c)?;
        assert_eq!(empty.matches("# HELP opengit_").count(), 5);
        assert_eq!(empty.matches(" gauge\n").count(), 5);
        assert_eq!(
            empty.lines().filter(|line| line.ends_with(" 0")).count(),
            14
        );

        tx.execute_batch(
            "INSERT INTO principals(name,kind) VALUES('private-actor','user');
             INSERT INTO repos(id,body) VALUES('private-a','{}'),('private-b','{}');
             INSERT INTO platform_tasks(id,actor,kind,payload,state,created,updated,available_at) VALUES
               ('q','private-actor','repository.import','{}','queued',1,1,0),
               ('delay','private-actor','repository.import','{}','queued',1,1,9999999999),
               ('r','private-actor','repository.import','{}','running',1,1,0),
               ('s','private-actor','repository.import','{}','succeeded',1,1,0),
               ('f','private-actor','repository.import','{}','failed',1,1,0),
               ('c','private-actor','repository.import','{}','cancelled',1,1,0),
               ('i','private-actor','search.index','{}','running',1,1,0);
             INSERT INTO webhooks VALUES('h','private-a','https://private-host/','','push',true,1);
             INSERT INTO events(id) VALUES(1),(2),(3),(4);
             INSERT INTO webhook_deliveries(hook,event,attempts,updated,retry_at,error) VALUES
               ('h',1,0,1,1,''),('h',2,1,1,1,'private-error'),
               ('h',3,1,1,0,''),('h',4,4,1,0,'private-error');
             INSERT INTO items(repo,number,body) VALUES
               ('private-a',1,'{}'),('private-a',2,'{}'),('private-a',3,'{}'),('private-a',4,'{}');
             INSERT INTO merge_queue(repo,number,token,method,head,created)
               SELECT repo,number,'private-token','merge','private-head',2 FROM items;
             INSERT INTO merge_queue_backoff VALUES
               ('private-a',2,2,1,'private-reason',9999999999),
               ('private-a',3,2,1,'private-reason',1),
               ('private-a',4,1,1,'private-reason',9999999999);",
        )?;
        let oid = "a".repeat(64);
        tx.execute(
            "INSERT INTO lfs_objects VALUES('private-a',?,3000000000),('private-b',?,3000000000)",
            params![oid, oid],
        )?;
        let snapshot = business_metrics(&c)?;
        assert!(!snapshot.contains("private-"));
        assert!(!snapshot.contains(&oid));
        let samples: Vec<_> = snapshot.lines().filter(|s| !s.starts_with('#')).collect();
        assert_eq!(
            samples,
            [
                "opengit_import_tasks{state=\"queued\"} 2",
                "opengit_import_tasks{state=\"running\"} 1",
                "opengit_import_tasks{state=\"succeeded\"} 1",
                "opengit_import_tasks{state=\"failed\"} 1",
                "opengit_import_tasks{state=\"cancelled\"} 1",
                "opengit_webhook_deliveries{state=\"pending\"} 1",
                "opengit_webhook_deliveries{state=\"retrying\"} 1",
                "opengit_webhook_deliveries{state=\"success\"} 1",
                "opengit_webhook_deliveries{state=\"failed\"} 1",
                "opengit_merge_queue_entries{state=\"queued\"} 2",
                "opengit_merge_queue_entries{state=\"backoff\"} 1",
                "opengit_merge_queue_entries{state=\"retry_due\"} 1",
                "opengit_lfs_objects 2",
                "opengit_lfs_storage_bytes 6000000000",
            ]
        );

        tx.execute_batch(
            "UPDATE platform_tasks SET state='failed' WHERE id='r';
             UPDATE webhook_deliveries SET retry_at=0,error='' WHERE event=2;
             UPDATE merge_queue_backoff SET retry_at=1 WHERE number=2;
             DELETE FROM lfs_objects WHERE repo='private-a';",
        )?;
        let changed = business_metrics(&c)?;
        for sample in [
            "opengit_import_tasks{state=\"running\"} 0",
            "opengit_import_tasks{state=\"failed\"} 2",
            "opengit_webhook_deliveries{state=\"retrying\"} 0",
            "opengit_webhook_deliveries{state=\"success\"} 2",
            "opengit_merge_queue_entries{state=\"backoff\"} 0",
            "opengit_merge_queue_entries{state=\"retry_due\"} 2",
            "opengit_lfs_storage_bytes 3000000000",
        ] {
            assert!(changed.lines().any(|line| line == sample), "{sample}");
        }
        Ok(())
    }

    #[test]
    fn missing_tables_do_not_report_zeroes() -> R<()> {
        let root = tempfile::tempdir()?;
        let db = Connection::local(root.path())?;
        let c = auth(&db, root.path(), "")?;
        assert!(business_metrics(&c).is_err());
        Ok(())
    }
}
