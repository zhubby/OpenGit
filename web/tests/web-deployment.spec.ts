/**
 * [INPUT]: 临时会话库、Web 外部入口、可变导入策略和本机模拟 GitLab。
 * [OUTPUT]: 版本冲突、审计、重启生效、同源、克隆与选仓、历史分页和后台预检许可回归。
 * [POS]: 仅使用临时数据库和回环网络，不访问已有服务、导入套接字或真实凭证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importAllowed, readWebDeployment, saveWebDeployment, startWebDeployment } from "../lib/admin/web-deployment";
import { sameOrigin } from "../lib/api/security";
import { closeSessionStoreForTests, sessionDatabase } from "../lib/auth/session";
import { historyPage } from "../lib/imports/history";
import { listSourceRepositories } from "../lib/imports/repositories";
import { sourceAgent, transport } from "../lib/imports/transport";
import { worker } from "../lib/imports/worker";
import { applyOrigins, cloneUrls, emptyOrigins } from "../lib/opengit/clone-urls";

const initial = { revision: "0", ...emptyOrigins, restrictImports: false, importOrigins: [] };
const changes = { webOrigin: "https://web.example.test", gitHttpOrigin: "https://git.example.test", gitSshOrigin: "ssh://ssh.example.test:8022" };
const keys = ["WEB_SESSION_DB", "WEB_SESSION_KEY", "WEB_DEPLOYMENT_IGNORE_ORIGINS", "WEB_ORIGIN", "WEB_IMPORT_SOCKET",
  "OPENGIT_GIT_HTTP_ORIGIN", "OPENGIT_GIT_SSH_ORIGIN", "OPENGIT_WEB_API_ORIGIN", "OPENGIT_HTTPS_PORT", "OPENGIT_SSH_PORT"];
const previous = new Map(keys.map(key => [key, process.env[key]]));
const deployed = "https://deployed.example.test";
let directory: string;

test.beforeEach(() => {
  closeSessionStoreForTests();
  directory = mkdtempSync(join(tmpdir(), "opengit-web-deployment-"));
  for (const key of keys) delete process.env[key];
  process.env.WEB_SESSION_DB = join(directory, "sessions.sqlite");
  process.env.WEB_SESSION_KEY = randomBytes(32).toString("base64");
  process.env.WEB_ORIGIN = deployed;
  process.env.OPENGIT_WEB_API_ORIGIN = "http://web.internal:3000";
  startWebDeployment();
});
test.afterEach(() => {
  closeSessionStoreForTests();
  applyOrigins(emptyOrigins);
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  rmSync(directory, { recursive: true, force: true });
});

test("external addresses apply on restart while the import policy changes immediately", () => {
  const check = (origin: string) => sameOrigin(new Request("http://web.internal:3000", { headers: { origin } }))?.status;
  const before = readWebDeployment();
  expect(before).toMatchObject({ ...initial, applied: emptyOrigins, sessionKeyConfigured: true, importsEnabled: false,
    active: { webOrigin: deployed, gitHttpOrigin: deployed + ":8443", gitSshOrigin: "ssh://deployed.example.test:2222" } });
  const input = { ...initial, ...changes, restrictImports: true, importOrigins: ["https://GITLAB.com:443/", "https://gitlab.com"] };
  const saved = saveWebDeployment(input, "admin");
  expect(saved).toMatchObject({ ...changes, revision: "1", active: before.active, applied: emptyOrigins, importOrigins: ["https://gitlab.com"] });
  expect(JSON.stringify(saved)).not.toContain(process.env.WEB_SESSION_KEY!);
  expect(JSON.stringify(saved)).not.toContain(directory);
  expect(check(deployed)).toBeUndefined();
  expect(check(changes.webOrigin)).toBe(403);
  expect(importAllowed("https://gitlab.com/group")).toBe(true);
  expect(importAllowed("https://gitlab.com:444")).toBe(false);
  expect(importAllowed("http://gitlab.com")).toBe(false);
  expect(importAllowed("https://gitlab.com.example.test")).toBe(false);
  expect(() => saveWebDeployment(input, "other")).toThrow("STALE");
  expect(sessionDatabase().prepare("SELECT revision,actor,updated_at FROM web_deployment").all())
    .toEqual([{ revision: 1, actor: "admin", updated_at: expect.any(Number) }]);
  closeSessionStoreForTests();
  startWebDeployment();
  expect(readWebDeployment()).toMatchObject({ applied: changes, active: changes });
  expect(check(deployed)).toBe(403);
  expect(check(changes.webOrigin)).toBeUndefined();
  expect(process.env.OPENGIT_WEB_API_ORIGIN).toBe("http://web.internal:3000");
  expect(process.env.WEB_ORIGIN).toBe(deployed);
  expect(cloneUrls("org", "demo")).toEqual({ http: "https://git.example.test/org/demo.git", ssh: "ssh://git@ssh.example.test:8022/org/demo.git" });
  process.env.WEB_DEPLOYMENT_IGNORE_ORIGINS = "1";
  startWebDeployment();
  expect(readWebDeployment()).toMatchObject({ ...changes, overridesDisabled: true, active: before.active, applied: emptyOrigins });
  expect(check(deployed)).toBeUndefined();
  expect(importAllowed("https://github.com")).toBe(false);
  delete process.env.WEB_DEPLOYMENT_IGNORE_ORIGINS;
  startWebDeployment();
  expect(saveWebDeployment({ ...initial, revision: "1" }, "admin")).toMatchObject({ applied: changes, active: changes });
  startWebDeployment();
  expect(readWebDeployment()).toMatchObject({ active: before.active, applied: emptyOrigins });
});

test("invalid origin, source and revision fields never create a pending version", () => {
  for (const bad of ["http://unsafe.example.test", "https://name:secret@host", "https://host/path", "https://host/#fragment", "https://host?q=1",
    "https://host:", "https://-host", "https://host..example.org", "https://" + "中国.".repeat(64) + "org",
    "https://host:65536", "https://host:0", "https://*.example.test", "https://host\\path", "https://\thost", "ssh://git.example.test"]) {
    expect(() => saveWebDeployment({ ...initial, webOrigin: bad }, "admin")).toThrow("INVALID");
  }
  for (const change of [{ gitSshOrigin: "https://example.test" }, { gitHttpOrigin: "ssh://example.test" },
    { importOrigins: ["https://example.test/team"] }, { importOrigins: ["https://u:p@example.test"] }, { importOrigins: [""] },
    { importOrigins: Array(33).fill("https://example.test") }, { revision: "01" }, { revision: "18446744073709551616" }]) {
    expect(() => saveWebDeployment({ ...initial, ...change }, "admin")).toThrow("INVALID");
  }
  expect(saveWebDeployment({ ...initial, webOrigin: "http://[::1]:3000" }, "admin").revision).toBe("1");
});

test("live restrictions apply to repository lists, history pages, existing connections and worker previews", async () => {
  let calls = 0;
  const server = createServer((_request, response) => {
    calls++;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify([{ id: 7, path_with_namespace: "demo/repo", default_branch: "trunk" }]));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP port");
  const site = `http://127.0.0.1:${address.port}`;
  const instance = site + "/gitlab";
  const credential = { instance, provider: "gitlab-self-managed" as const, id: "1", label: "demo", version: 1 };
  const agent = await sourceAgent(credential);
  try {
    const expected = { source: instance + "/demo/repo.git", branch: "trunk" };
    const policy = saveWebDeployment({ ...initial, restrictImports: true, importOrigins: [site] }, "admin");
    expect(await listSourceRepositories(credential, "test-only")).toMatchObject([expected]);
    expect(calls).toBe(1);
    saveWebDeployment({ ...policy, importOrigins: [] }, "admin");
    await expect(listSourceRepositories(credential, "test-only")).rejects.toThrow("SOURCE_INVALID");
    await expect(historyPage({ source: expected.source, instances: [credential] })).rejects.toThrow("SOURCE_INVALID");
    await expect(transport(new URL(instance + "/"), agent)(instance + "/api/v4/projects", {})).rejects.toThrow("SOURCE_INVALID");
    await expect(worker("preview", { instance, source: expected.source })).rejects.toMatchObject({ status: 403 });
    expect(calls).toBe(1);
  } finally {
    await agent.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
