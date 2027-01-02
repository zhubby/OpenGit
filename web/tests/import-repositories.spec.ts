/**
 * [INPUT]: GitHub、GitLab 仓库列表 SDK 的隔离 HTTP 响应与模拟访问令牌。
 * [OUTPUT]: 分页、去重、默认分支检测、访问拒绝、限流与网络错误的回归断言。
 * [POS]: 仓库导入的选仓阶段，MockAgent 禁止外网连接。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { MockAgent } from "undici";
import { collectSourceRepositories } from "../lib/imports/repositories";
import { sourceApiError } from "../lib/imports/transport";

const origin = "https://git.example.test:9443";
const gitlab = { provider: "gitlab-self-managed" as const, instance: origin + "/gitlab" };
const headers = { "content-type": "application/json" };
const project = (id: number) => ({ id, path_with_namespace: "group/sub/repo-" + id });
const token = "test-only";

function projects(agent: MockAgent, page: number) {
  return agent.get(origin).intercept({
    method: "GET", headers: { "private-token": token },
    path: path => {
      const url = new URL(path, origin);
      return url.pathname === "/gitlab/api/v4/projects" && url.searchParams.get("page") === String(page)
        && url.searchParams.get("pagination") === "offset" && url.searchParams.get("membership") === "true"
        && url.searchParams.get("per_page") === "100";
    },
  });
}

test("GitLab Link-only pagination advances by one on the original instance despite an unrelated URL", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  try {
    const first = Array.from({ length: 100 }, (_, i) => project(i + 1));
    projects(agent, 1).reply(200, first, { headers: { ...headers,
      link: '<https://unrelated.invalid/projects?page=9&membership=false>; rel="next"' } });
    projects(agent, 2).reply(200, [project(100), { ...project(101), default_branch: "release/test" }], {
      headers: { ...headers, link: '<https://unrelated.invalid/projects?page=1>; rel="prev"' },
    });
    const rows = await collectSourceRepositories(gitlab, token, agent);
    expect(rows).toHaveLength(101);
    expect(rows[100]).toMatchObject({ id: "101", branch: "release/test", source: gitlab.instance + "/group/sub/repo-101.git" });
    expect(rows[0].branch).toBe("");
    agent.assertNoPendingInterceptors();
  } finally { await agent.close(); }
});

test("GitLab honors X-Next-Page and stops after five pages even when a proxy repeats the next link", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  try {
    projects(agent, 1).reply(200, [project(1)], { headers: { ...headers, "x-next-page": "2" } });
    for (let page = 2; page <= 5; page++) {
      projects(agent, page).reply(200, [project(page)], { headers: { ...headers, link: '<https://host.invalid>; rel="next"' } });
    }
    const rows = await collectSourceRepositories(gitlab, token, agent);
    expect(rows.map(row => row.id)).toEqual(["1", "2", "3", "4", "5"]);
    agent.assertNoPendingInterceptors();
  } finally { await agent.close(); }
});

test("GitHub keeps an unknown default branch empty for Git HEAD discovery", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  try {
    agent.get("https://api.github.com").intercept({ method: "GET", path: /^\/user\/repos\?/ }).reply(200, [
      { id: 1, name: "demo", owner: { login: "alice" } },
      { id: 2, name: "trunk", owner: { login: "alice" }, default_branch: "trunk" },
    ], { headers });
    const rows = await collectSourceRepositories({ provider: "github", instance: "https://github.com" }, token, agent);
    expect(rows.map(row => row.branch)).toEqual(["", "trunk"]);
    agent.assertNoPendingInterceptors();
  } finally { await agent.close(); }
});

for (const site of [gitlab, { provider: "github" as const, instance: "https://github.com" }]) {
  test(`${site.provider} distinguishes access denial, rate limits and connection failure`, async () => {
    const agent = new MockAgent();
    agent.disableNetConnect();
    const intercept = () => site === gitlab ? projects(agent, 1)
      : agent.get("https://api.github.com").intercept({ method: "GET", path: /^\/user\/repos\?/ });
    async function failure() {
      try { await collectSourceRepositories(site, token, agent); }
      catch (error) { return sourceApiError(error); }
      throw new Error("Expected a repository list failure");
    }
    try {
      intercept().reply(401, "private response");
      expect(await failure()).toMatchObject({ reason: "denied" });
      intercept().reply(403, "", { headers: { "retry-after": "31" } });
      expect(await failure()).toMatchObject({ reason: "limited", retryAfter: 31 });
      intercept().reply(429, "", { headers: { "retry-after": "61" } });
      expect(await failure()).toMatchObject({ reason: "limited", retryAfter: 61 });
      intercept().reply(403, "", { headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now()/1000) + 90) } });
      expect(await failure()).toMatchObject({ reason: "limited", retryAfter: expect.any(Number) });
      intercept().replyWithError(new Error("connect timeout"));
      expect(await failure()).toBeUndefined();
      agent.assertNoPendingInterceptors();
    } finally { await agent.close(); }
  });
}
