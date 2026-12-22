/**
 * [INPUT]: 本人或部署密钥的 gRPC 响应，含 CLI 可设置的 int64 到期时间。
 * [OUTPUT]: 验证只投影个人密钥摘要并正确处理 Web 日期上限。
 * [POS]: 纯投影回归，实际 SSH 鉴权由 ssh-keys-live 套件验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { projectSshKey } from "../lib/account/ssh-keys";

const record = {
  id: "1".repeat(32), title: "Laptop", created: "1781000000", lastUsed: "1781000040",
  publicKey: "unprojected", fingerprint: "SHA256:" + "A".repeat(43), writable: true, repo: "",
};

test("only projects personal key metadata and distinguishes distant expiry dates from unlimited access", () => {
  expect(projectSshKey(record)).toEqual({
    id: record.id, title: "Laptop", created: 1781000000, lastUsed: 1781000040, expires: 0, fingerprint: record.fingerprint,
  });
  expect(projectSshKey({ ...record, expires: "253402300799" }).expires).toBe(253402300799);
  for (const expires of ["253402300800", "9223372036854775807"]) {
    expect(projectSshKey({ ...record, expires }).expires).toBeNull();
  }
  for (const expires of ["-1", "01", "1.1", "9223372036854775808"]) {
    expect(() => projectSshKey({ ...record, expires })).toThrow("Invalid SSH key expiry.");
  }
  expect(() => projectSshKey({ ...record, repo: "owner/repo" })).toThrow("Invalid personal SSH key.");
});
