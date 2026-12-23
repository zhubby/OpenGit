/**
 * [INPUT]: 标准 Git 补丁中的路径、文件模式、二进制标记和截断样本。
 * [OUTPUT]: 变更文件索引、统计与部分补丁边界的回归断言。
 * [POS]: 纯函数测试，与浏览器中的真实 Git 交互互补。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { indexPatch } from "../lib/commit-patch";

test("indexes spaces, quoted UTF-8 names, moves, deletions and mode-only changes", () => {
  const files = indexPatch([
    "diff --git a/a b.bin b/a b.bin", "new file mode 100644", "Binary files /dev/null and b/a b.bin differ",
    'diff --git "a/\\344\\270\\255.txt" "b/\\344\\270\\255.txt"', "deleted file mode 100644",
    '--- "a/\\344\\270\\255.txt"', "+++ /dev/null", "@@ -1 +0,0 @@", "-old",
    "diff --git a/a b/c.txt b/b/c.txt", "similarity index 100%", "rename from a b/c.txt", "rename to b/c.txt",
    "diff --git a/run me.sh b/run me.sh", "old mode 100644", "new mode 100755", "",
  ].join("\n"), false);
  expect(files).toMatchObject([
    { type: "add", path: "a b.bin", binary: true, additions: 0, deletions: 0 },
    { type: "delete", path: "中.txt", binary: false, deletions: 1 },
    { type: "rename", path: "b/c.txt", previous: "a b/c.txt", rows: 0 },
    { type: "modify", path: "run me.sh", oldMode: "100644", newMode: "100755", rows: 0 },
  ]);
});

test("counts only changed lines and never labels a truncated last block as complete", () => {
  const patch = [
    "diff --git a/release notes b/release notes", "--- a/release notes\t", "+++ b/release notes\t",
    "@@ -1,2 +1,3 @@", " same", "--- old", "+++ changed", "+diff --git a/example b/example",
    "\\ No newline at end of file", "diff --git a/f b/f", "--- a/f", "+++ b/f", "@@ -1 +1 @@", "-old", "+part",
  ].join("\n");
  const files = indexPatch(patch, true);
  expect(files).toMatchObject([
    { type: "modify", path: "release notes", partial: false, additions: 2, deletions: 1 },
    { type: "modify", path: "f", partial: true },
  ]);
  expect(files.map(file => file.source).join("")).toBe(patch);
  expect(indexPatch("", false)).toEqual([]);
});
