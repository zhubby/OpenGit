/**
 * [INPUT]: Octokit、GitBeaker、受控 HTTPS 响应与临时只读凭证。
 * [OUTPUT]: 公有及私有实例的 API 路径与重定向限制、GitLab 短页续读、重试、父项匹配、评审和项目身份校验。
 * [POS]: 只替换网络传输，真实调用 SDK，不使用外部账号。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test, expect } from "@playwright/test";
import { MockAgent } from "undici";
import { transport } from "../lib/imports/transport";
import { collect } from "../lib/imports/history";
import type { Instance } from "../lib/imports/source";

const source = "https://github.com/example/demo";
const origin = "https://api.github.com";
const path = "/repos/example/demo";
const privateOrigin = "https://git.example.test:9443";
const ghes = privateOrigin + "/ghes";
const gitlab = privateOrigin + "/gitlab";
const ghesPath = "/ghes/api/v3" + path;
const project = { id: 42, full_name: "example/demo" };
const time = "2026-01-02T00:01:00Z";
const user = { login: "contributor", id: 80 };
const headers = { "content-type": "application/json" };

const privateInstances: Instance[] = [
  { instance: ghes, provider: "ghes" },
  { instance: gitlab, provider: "gitlab-self-managed" },
];

async function checkGitHub(source: string, origin: string, path: string, expected: string, configured: Instance[] = []) {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const host = agent.get(origin);
  const auth = { authorization: "token test-read-only" };
  const match = (route: string) => host.intercept({ method: "GET", path: route, headers: auth });
  match(path).reply(200,project,{ headers }).times(7);
  const labels = path + "/labels?per_page=10&page=1";
  match(labels).reply(429,"", { headers: { "retry-after":"0" } });
  match(labels).reply(200,[{ id:1,name:"bug" }], { headers: { ...headers, link: '<https://unrelated.invalid/>; rel="next"' } });
  match(path + "/labels?per_page=10&page=2").reply(200,[], { headers });
  match(path + "/milestones?per_page=10&page=1&state=all").reply(200,[], { headers });
  const item = { user, created_at:time, number:5, state:"open", title:"Question" };
  const query = "?per_page=10&page=1&state=all&sort=created&direction=asc";
  match(path + "/issues" + query).reply(200,[{ ...item,id:2 },{ ...item,id:3,number:6,pull_request:{} }], { headers });
  match(path + "/pulls" + query).reply(200,[{ ...item,id:4,number:6,merged_at:time }], { headers });
  const review = { user, pull_request_url:origin + path + "/pulls/6" };
  match(path + "/pulls/6/reviews?per_page=10&page=1").reply(200,[
    { ...review,id:6,state:"PENDING" },{ ...review,id:7,state:"APPROVED",submitted_at:time },
  ], { headers });
  match(path + "/issues/comments?per_page=10&page=1&sort=created&direction=asc").reply(200,[
    { id:8,user,created_at:time,body:"Reply",issue_url:origin + path + "/issues/6" },
  ],{ headers });
  try {
    let cursor = "", skipped = 0;
    const records = [];
    do {
      const page = await collect({ source, token:"test-read-only", cursor, instances: configured },agent);
      expect(page.source).toBe(expected);
      records.push(...page.records);
      skipped += page.skipped;
      cursor = page.next;
    } while (cursor);
    expect(skipped).toBe(2);
    expect(records.map(r => r.kind)).toEqual(["label","issue","mr","review","comment"]);
    expect(records[2]).toMatchObject({ number:"6", state:"merged", externalId:"4" });
    expect(records[3]).toMatchObject({ number:"6", verdict:"approve" });
    agent.assertNoPendingInterceptors();
  } finally { await agent.close(); }
}

test("Octokit reads bounded pages and skips placeholders and pending reviews", async () => {
  await checkGitHub(source, origin, path, "github.com/example/demo");
});

test("GHES keeps every page and parent on its configured port and API prefix", async () => {
  await checkGitHub(ghes + "/example/demo", privateOrigin, ghesPath, "ghes/2bde236b4b986adc56e43a28/42", privateInstances);
});

test("GHES rejects parents from the public API, other instances and other repositories", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const host = agent.get(privateOrigin);
  const invalid = [origin + path, privateOrigin + "/GHES/api/v3" + path,
    privateOrigin + "/other/api/v3" + path, privateOrigin + ghesPath + "-other"];
  const cursor = Buffer.from(JSON.stringify({ id: 42, stage: "comments", page: 1, parents: [] })).toString("base64url");
  try {
    for (const parent of invalid) {
      host.intercept({ path: ghesPath }).reply(200, project, { headers });
      host.intercept({ path: ghesPath + "/issues/comments?per_page=10&page=1&sort=created&direction=asc" })
        .reply(200, [{ id: 8, user, body: "Reply", issue_url: parent + "/issues/6" }], { headers });
      await expect(collect({ source: ghes + "/example/demo", cursor, instances: privateInstances }, agent)).rejects.toThrow("HISTORY_PARENT");
    }
    agent.assertNoPendingInterceptors();
  } finally { await agent.close(); }
});

test("GitLab.com and self-managed GitLab keep API v4, token headers and distinct source keys", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  try {
    for (const [instance, expected] of [["https://gitlab.com", "gl/e7be96a51bd0192a72840d2e/42"], [gitlab, "gl/dfab0538416f53808c058372/42"]]) {
      const url = new URL(instance);
      const host = agent.get(url.origin);
      const api = url.pathname.replace(/\/$/, "") + "/api/v4/projects/";
      const match = (route: string) => host.intercept({ method: "GET", path: api + route, headers: { "private-token": "test-gl" } });
      match("example%2Fdemo").reply(200, { id: 42, path_with_namespace: "example/demo" }, { headers });
      match("42/labels?per_page=10&page=1").reply(200, [{ id: 7, name: "bug" }], { headers });
      const page = await collect({ source: instance + "/example/demo", token: "test-gl", instances: privateInstances }, agent);
      expect(page.source).toBe(expected);
      expect(page.records).toMatchObject([{ kind: "label", title: "bug" }]);
    }
    agent.assertNoPendingInterceptors();
  } finally { await agent.close(); }
});

test("GitLab follows short Link-only pages of issues and notes using the original project and parent", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const host = agent.get(privateOrigin);
  const input = { source: gitlab + "/example/demo", instances: privateInstances, token: "test-gl" };
  const next = { ...headers, link: '<https://unrelated.invalid/other?page=7>; rel="next"' };
  const page = (route: string, n: number) => host.intercept({
    headers: { "private-token": "test-gl" },
    path: value => {
      const url = new URL(value, privateOrigin);
      return url.pathname === "/gitlab/api/v4/projects/42/" + route && url.searchParams.get("page") === String(n);
    },
  });
  const note = { system: false, internal: false, noteable_iid: 3, body: "Reply" };
  page("issues", 1).reply(200, [{ id: 10, iid: 3, confidential: false, title: "Issue" }], { headers: next });
  page("issues/3/notes", 1).reply(200, [{ ...note, id: 11 }], { headers: next });
  page("issues/3/notes", 2).reply(200, [{ ...note, id: 12 }], { headers });
  page("issues", 2).reply(200, [{ id: 13, iid: 4, confidential: false, title: "Next issue" }], { headers });
  try {
    let cursor = Buffer.from(JSON.stringify({ id: 42, stage: "issues", page: 1, parents: [] })).toString("base64url");
    for (const [id, number] of [["10", "3"], ["11", "3"], ["12", "3"], ["13", "4"]]) {
      const batch = await collect({ ...input, cursor }, agent);
      expect(batch.records).toMatchObject([{ externalId: id, number }]);
      cursor = batch.next;
    }
    agent.assertNoPendingInterceptors();
  } finally { await agent.close(); }
});

test("stops if a GitHub path resolves to another repository between pages", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const host = agent.get(origin);
  host.intercept({ path }).reply(200,project,{ headers });
  host.intercept({ path:path + "/labels?per_page=10&page=1" }).reply(200,[],{ headers });
  host.intercept({ path }).reply(200,{...project,id:43},{ headers });
  try {
    const first = await collect({ source },agent);
    await expect(collect({ source, cursor:first.next },agent)).rejects.toThrow("HISTORY_PROJECT");
    agent.assertNoPendingInterceptors();
  } finally { await agent.close(); }
});

test("GitLab API transport rejects redirects, downgrades and paths outside the instance", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const base = new URL(gitlab + "/api/v4/");
  const get = transport(base, agent);
  try {
    agent.get(privateOrigin).intercept({ path: base.pathname + "projects" })
      .reply(302, "", { headers: { location: "https://another.example.test/api/v4/projects" } });
    await expect(get(base.href + "projects", {})).rejects.toThrow("HISTORY_ACCESS");
    for (const url of [base.href.replace("https:", "http:"), privateOrigin + "/api/v4/", base.href + "../projects"]) {
      await expect(get(url, {})).rejects.toThrow("HISTORY_ORIGIN");
    }
    agent.assertNoPendingInterceptors();
  } finally { await agent.close(); }
});
