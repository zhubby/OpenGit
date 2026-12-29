/**
 * [INPUT]: 按用户名排序、包含停用和已加入账号的模拟 ListUsers 分页。
 * [OUTPUT]: 跨页排除、候选上限、精确匹配补查和取消检索的回归断言。
 * [POS]: 组织成员候选的 BFF 逻辑，所有权和真实弹窗由 access-live 验收。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { expect, test } from "@playwright/test";
import { memberCandidates } from "../lib/access/member-candidates";

const users = Array.from({ length: 200 }, (_, index) => ({ login: "a-writer-" + String(index).padStart(3, "0"), disabled: false }));

test("searches past disabled accounts and current members using the unfiltered offset", async () => {
  const offsets: string[] = [];
  const rows = [
    ...users.map(user => ({ ...user, disabled: true })),
    ...users.map(user => ({ ...user, login: "b-" + user.login })),
    { login: "writer", disabled: false },
  ];
  const existing = new Set(rows.slice(200, 400).map(row => row.login));
  const result = await memberCandidates({
    async listUsers(_, { query, after, limit }) {
      expect(query).toBe("writ");
      expect(limit).toBe("200");
      offsets.push(String(after));
      return { users: rows.slice(Number(after), Number(after) + Number(limit)) };
    },
    async profileByLogin() { throw new Error("Exhausted pages do not require a profile lookup."); },
  }, "token", "writ", existing, new AbortController().signal);
  expect(offsets).toEqual(["0", "200", "400"]);
  expect(result).toEqual(["writer"]);
});

test("prefers an eligible exact match outside a full result page without scanning the directory", async () => {
  for (const disabled of [true, false]) {
    const result = await memberCandidates({
      async listUsers(_, { after }) { expect(after).toBe("0"); return { users }; },
      async profileByLogin(_, login) { return { login, disabled }; },
    }, "token", "writer", new Set(), new AbortController().signal);
    expect(result).toHaveLength(20);
    expect(result[0]).toBe(disabled ? users[0].login : "writer");
    expect(result.includes("writer")).toBe(!disabled);
  }
});

test("stops reading more pages when the member picker cancels an obsolete request", async () => {
  const controller = new AbortController();
  await expect(memberCandidates({
    async listUsers(_, { after }) {
      expect(after).toBe("0");
      controller.abort();
      return { users: users.map(user => ({ ...user, disabled: true })) };
    },
    async profileByLogin() { throw new Error("Unexpected exact match lookup."); },
  }, "token", "writer", new Set(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
});
