/**
 * [INPUT]: 发布 API 的 base64url 键、受控附件迭代器、摘要、长度及取消信号。
 * [OUTPUT]: 末块、摘要错误、长度错误、超时和取消的确定性回归。
 * [POS]: 不依赖远端的附件下载完整性边界测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { decodeReleaseKey, releaseRouteKey } from "../lib/releases-live/contracts";
import { verifiedAssetBody, type AssetFrame } from "../lib/releases-live/download";
const checksum = (value: string) => createHash("sha256").update(value).digest("hex");
async function* frames(...values: string[]) { for (const value of values) yield { data: Buffer.from(value) }; }
function body(iterator: AsyncIterator<AssetFrame>, first: IteratorResult<AssetFrame>, size: bigint, hash: string, cancelled: () => void = () => {}) { return verifiedAssetBody(iterator, first, size, hash, cancelled, new AbortController().signal); }
test("release API keys preserve slashes and reject noncanonical encodings", () => {
  const key = releaseRouteKey("release/中文-v1"); expect(decodeReleaseKey(key)).toBe("release/中文-v1");
  for (const invalid of ["", "a=", "a", "Lw==", releaseRouteKey("a\n")]) expect(decodeReleaseKey(invalid)).toBeNull();
});
test("asset stream returns verified bytes including an empty asset", async () => {
  const input = frames("first", "last"); const stream = body(input, await input.next(), BigInt(9), checksum("firstlast"));
  expect(await new Response(stream).text()).toBe("firstlast");
  const empty = frames(); expect(await new Response(body(empty, await empty.next(), BigInt(0), checksum(""))).text()).toBe("");
});
test("asset stream withholds the final chunk after an upstream terminal failure", async () => {
  let cancelled = false;
  async function* broken() { yield { data: Buffer.from("first") }; yield { data: Buffer.from("last") }; throw new Error("terminal checksum error"); }
  const input = broken(); const reader = body(input, await input.next(), BigInt(9), checksum("firstlast"), () => { cancelled = true; }).getReader();
  expect(Buffer.from((await reader.read()).value!).toString()).toBe("first");
  await expect(reader.read()).rejects.toThrow("Asset download failed."); expect(cancelled).toBe(true);
});
test("asset stream rejects checksum and size mismatches without completing", async () => {
  for (const [size, hash] of [[BigInt(4), checksum("oops")], [BigInt(5), checksum("last")]] as const) {
    const input = frames("last"); const reader = body(input, await input.next(), size, hash).getReader();
    await expect(reader.read()).rejects.toThrow("Asset download failed.");
  }
});
test("cancelling an asset response releases the upstream", async () => {
  let cancelled = false; const input = frames("one", "two"); const reader = body(input, await input.next(), BigInt(6), checksum("onetwo"), () => { cancelled = true; }).getReader();
  await reader.cancel(); expect(cancelled).toBe(true);
});
