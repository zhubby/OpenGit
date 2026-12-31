/**
 * [INPUT]: 一次性实例的进程控制、CLI 身份与专用 Web SQLite 路径。
 * [OUTPUT]: 仅回环随机路径上的验收控制服务，支持上游中断、断流、代次轮换、容量、注册策略、账号动作与会话到期与实例/仓库权限及语言表故障。
 * [POS]: 本地真实集成 runner 的测试设施，不进入 Web 产品路由或已有实例。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import http from "node:http";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export async function integrationControl({ og, userEnvironments, repository, secondRepository, sessionDatabase, restartWeb, stopOpenGit, restartOpenGit, rotateOpenGitEpoch, advanceEventSequence, setSeedAdmin, setPreferencesAvailable, expireAction, upstreamStreams, disconnectStreams }) {
  const prefix = `/${randomBytes(24).toString("hex")}`;
  let tail = Promise.resolve();
  const server = http.createServer((request, response) => {
    tail = tail.then(async () => {
      try {
        if (request.method !== "POST" || !request.url?.startsWith(`${prefix}/`)) throw new Error("Unknown control operation.");
        let raw = "";
        for await (const chunk of request) { raw += chunk; if (raw.length > 16_384) throw new Error("Control input exceeds limit."); }
        const input = JSON.parse(raw || "{}");
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid control input.");
        const route = request.url.slice(prefix.length);
        const repo = input.repo ?? repository;
        if (![repository, secondRepository].includes(repo)) throw new Error("Repository is outside the disposable fixture.");
        const login = input.login ?? "reader";
        if (!userEnvironments.has(login)) throw new Error("Unknown disposable identity.");
        let result = {};
        if (route === "/registration") {
          const { mode, requireEmailVerify } = input;
          if (!["open", "verified_email", "invite_only", "closed"].includes(mode) || typeof requireEmailVerify !== "boolean") {
            throw new Error("Invalid registration fixture.");
          }
          const read = async () => JSON.parse((await og(["api", "GetRegistrationPolicy"])).output);
          const { version } = await read();
          await og(["api", "UpdateRegistrationPolicy", "--input", "-"], { input: JSON.stringify({ mode, requireEmailVerify, version }) });
          const current = await read();
          if (current.mode !== mode || (current.requireEmailVerify ?? false) !== requireEmailVerify || BigInt(current.version) !== BigInt(version) + 1n) {
            throw new Error("Registration policy was not updated.");
          }
          result = { mode, requireEmailVerify };
        } else if (route === "/expire-action") {
          if (!/^security-[a-f0-9]{12}$/.test(input.account) || !["verify", "reset", "challenge"].includes(input.kind)) {
            throw new Error("Invalid security fixture.");
          }
          await expireAction(input.account, input.kind);
        } else if (route === "/grant") {
          if (login === "alice") throw new Error("The fixture owner cannot be changed.");
          if (input.role === "remove") await og(["repo", "revoke", login, "-R", repo, "--yes"]);
          else if (["read", "triage", "write", "maintain", "admin"].includes(input.role)) await og(["repo", "grant", login, "-R", repo, "--role", input.role]);
          else throw new Error("Invalid fixture role.");
        } else if (route === "/comment") {
          if (typeof input.body !== "string" || !input.body || input.body.length > 8_000) throw new Error("A bounded comment body is required.");
          result = JSON.parse((await og(["issue", "comment", "1", "-R", repo, "--body", input.body, "--json"], { env: userEnvironments.get(input.login ?? "writer") })).output);
        } else if (route === "/restart-web") await restartWeb();
        else if (route === "/stop-opengit") await stopOpenGit();
        else if (route === "/restart-opengit") await restartOpenGit();
        else if (route === "/preferences-availability") {
          if (typeof input.available !== "boolean" || typeof setPreferencesAvailable !== "function") throw new Error("Invalid disposable preference availability.");
          result = await setPreferencesAvailable(input.available);
        }
        else if (route === "/rotate-epoch") { await rotateOpenGitEpoch(); result = { rotated: true }; }
        else if (route === "/advance-event-sequence") result = await advanceEventSequence();
        else if (route === "/saturate-upstream") result = await upstreamStreams.saturate();
        else if (route === "/release-upstream") result = await upstreamStreams.release();
        else if (route === "/session-deadline") {
          const db = new DatabaseSync(sessionDatabase);
          try {
            db.exec("PRAGMA busy_timeout=5000");
            const expiresAt = Date.now() + 10_000;
            const changed = Number(db.prepare("UPDATE web_sessions SET expires_at=?, idle_expires_at=? WHERE login=?").run(expiresAt, expiresAt, login).changes);
            if (!changed) throw new Error("No disposable Web session was updated.");
            result = { changed, expiresAt };
          } finally { db.close(); }
        }
        else if (route === "/disconnect-streams") result = { disconnected: disconnectStreams() };
        else if (route === "/stats") result = JSON.parse((await og(["admin", "stats", "--json"])).output);
        else if (route === "/monitoring") result = JSON.parse((await og(["admin", "monitor", "--json"])).output);
        else if (route === "/seed-admin") {
          if (typeof input.admin !== "boolean" || typeof setSeedAdmin !== "function") throw new Error("Invalid disposable administrator state.");
          result = await setSeedAdmin(input.admin);
        }
        else if (route === "/cursor") {
          const repoInfo = JSON.parse((await og(["repo", "view", "-R", repo, "--json"])).output);
          const db = new DatabaseSync(sessionDatabase);
          try {
            db.exec("PRAGMA busy_timeout=5000");
            if (input.action === "delete") result = { changed: Number(db.prepare("DELETE FROM web_event_cursors WHERE login=? AND repo_id=?").run(login, repoInfo.id).changes) };
            else if (input.action === "expire") result = { changed: Number(db.prepare("UPDATE web_event_cursors SET expires_at=0 WHERE login=? AND repo_id=?").run(login, repoInfo.id).changes) };
            else throw new Error("Invalid cursor mutation.");
          } finally { db.close(); }
        } else throw new Error("Unknown control operation.");
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: result }));
      } catch {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "Disposable integration control operation failed." }));
      }
    });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return {
    url: `http://127.0.0.1:${server.address().port}${prefix}`,
    async close() { await tail; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}
