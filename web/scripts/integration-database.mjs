/**
 * [INPUT]: 仅供当前 runner 使用的空目录、进程环境和数据库类型。
 * [OUTPUT]: 独立 Core 存储配置及用于验收故障注入的受限 SQL 执行器。
 * [POS]: PostgreSQL 只监听随机私有目录的 Unix 套接字，不读外部连接配置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function acceptanceDatabase(temporary, env, postgres) {
  const data = path.join(temporary, "data");
  if (!postgres) return {
    config: { OPENGIT_DATABASE: "sqlite", OPENGIT_DATA: data },
    open() {
      const db = new DatabaseSync(path.join(data, "meta.db"));
      db.exec("PRAGMA busy_timeout=5000");
      return db;
    },
    close() {},
  };

  const dir = mkdtempSync("/tmp/og-test-");
  const cluster = path.join(dir, "pg");
  const local = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("PG")));
  const run = (file, args, input) => execFileSync(file, args, {
    env: { ...local, PGHOST: dir, PGDATABASE: "postgres", PGCONNECT_TIMEOUT: "5" },
    input, encoding: "utf8", timeout: 60000, stdio: "pipe",
  }).trim();
  const cleanup = () => {
    run("pg_ctl", ["-D", cluster, "-m", "fast", "-w", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    run("initdb", ["-D", cluster, "--locale=C", "-E", "UTF8", "--auth-local=trust", "--auth-host=reject"]);
    run("pg_ctl", ["-D", cluster, "-l", path.join(dir, "postgres.log"), "-o", `-k ${dir} -c listen_addresses=''`, "-w", "start"]);
  } catch (error) {
    try { cleanup(); } catch { /* 启动结果不明时保留隔离目录。 */ }
    throw error;
  }

  // 仅固定测试语句，参数经 psql 的 SQL 字面量引用，避免 JS 解析大整数。
  function sql(statement, values) {
    const args = ["-XAtq", "-v", "ON_ERROR_STOP=1"];
    let n = 0;
    const query = statement.replaceAll("?", () => {
      args.push("-v", `p${n}=${values[n]}`);
      return `:'p${n++}'`;
    });
    if (n !== values.length) throw new Error("Incorrect fixture parameter count");
    return run("psql", args, query + ";\n");
  }
  return {
    config: { OPENGIT_DATABASE: "postgres", OPENGIT_DATA: data, OPENGIT_DATABASE_URL: `host=${dir} dbname=postgres sslmode=disable` },
    open() {
      return {
        get: (statement, ...values) => sql(statement, values),
        exec: statement => sql(statement, []),
        prepare(statement) {
          return {
            get(...values) {
              const row = sql(`SELECT row_to_json(t) FROM (${statement}) AS t`, values);
              return row ? JSON.parse(row) : undefined;
            },
            run(...values) {
              const count = sql(`WITH changed AS (${statement} RETURNING 1) SELECT count(*) FROM changed`, values);
              return { changes: Number(count) };
            },
          };
        },
        close() {},
      };
    },
    close: cleanup,
  };
}
