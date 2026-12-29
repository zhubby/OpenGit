/**
 * [INPUT]: 仓库权限、直接派生关系、Git 引用输出和发布标题。
 * [OUTPUT]: 合并来源、发布目标排序与去重、标题生成版本标识的边界回归。
 * [POS]: 独立表单的纯函数检查，不依赖上游会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import type { Repo } from "../lib/fixtures";
import { releaseIdentifier, releaseTargets } from "../lib/releases-live/targets";
import { mergeSources } from "../lib/reviews-live/sources";

test("merge sources include only writable direct forks and a writable target", () => {
  const repo: Repo = {
    owner: "alice", name: "demo", id: "1", role: "1", branch: "main", description: "",
    language: "Rust", updated: "", stars: 0, visibility: "PRIVATE",
  };
  const fork = { ...repo, id: "2", owner: "bob", upstreamId: "1", role: "3" };
  const visible = [
    repo, fork, { ...fork, id: "3", name: "indirect", upstreamId: "2" },
    { ...fork, id: "4", name: "archived", archived: true },
    { ...fork, id: "5", name: "read-only", role: "2" },
  ];
  expect(mergeSources(repo, visible)).toEqual(["bob/demo"]);
  expect(mergeSources({ ...repo, role: "4" }, visible)).toEqual(["alice/demo", "bob/demo"]);
  expect(mergeSources({ ...repo, archived: true }, visible)).toEqual([]);
});

test("release targets prefer the default branch and distinguish same-named refs", () => {
  const refs = [
    "heads/feature/x", "tags/main", "tags/used", "heads/main", "notes/test",
    "tags/new/test", "heads/" + "长".repeat(80),
  ].map(name => "refs/" + name + " " + "a".repeat(40)).join("\n");
  expect(releaseTargets(refs + "\nrefs/heads/truncated abc", "main", ["used"])).toEqual([
    "refs/heads/main", "refs/heads/feature/x", "refs/tags/main", "refs/tags/new/test",
  ]);
  expect(releaseTargets("", "main", [])).toEqual([]);
});

test("release identifiers preserve existing tags and clean branch-based version names", () => {
  const branch = "refs/heads/main";
  expect(releaseIdentifier("Different title", "refs/tags/系列/v1.2")).toBe("系列/v1.2");
  expect(releaseIdentifier("  v1.2.3  ", branch)).toBe("v1.2.3");
  expect(releaseIdentifier("第一版 / 修复", branch)).toBe("第一版-修复");
  expect(releaseIdentifier("..v2..fix.lock.lock.", branch)).toBe("v2-fix");
  expect(releaseIdentifier("build@{1", branch)).toBe("build-1");
  expect(releaseIdentifier(" ~^:?*[\\/ ", branch)).toBe("");
});
