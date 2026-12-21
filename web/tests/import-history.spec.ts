/**
 * [INPUT]: Octokit、受控 HTTPS 响应与临时只读凭证。
 * [OUTPUT]: GitHub 分页、重试、父项匹配、评审和项目身份校验。
 * [POS]: 只替换网络传输，真实调用 SDK，不使用外部账号。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test, expect } from "@playwright/test";
import { MockAgent } from "undici";
import { collect } from "../lib/imports/history";

const source = "https://github.com/example/demo";
const origin = "https://api.github.com";
const path = "/repos/example/demo";
const project = { id: 42, full_name: "example/demo" };
const time = "2026-01-02T00:01:00Z";
const user = { login: "contributor", id: 80 };
const headers = { "content-type": "application/json" };

test("Octokit reads bounded pages and skips placeholders and pending reviews", async () => {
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
      const page = await collect({ source, token:"test-read-only", cursor },agent);
      expect(page.source).toBe("github.com/example/demo");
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
