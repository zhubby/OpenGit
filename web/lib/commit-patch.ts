/**
 * [INPUT]: libgit2 的统一补丁及上游截断标记。
 * [OUTPUT]: 按文件索引的路径、状态、模式与增删行数，保留原文供展开时解析。
 * [POS]: react-diff-view 的文件头适配层，补足空格路径、Git 引号、纯改名和二进制标记。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { DiffType } from "react-diff-view";

function unquote(path: string) {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const decoder = new TextDecoder();
  return path.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\[\\"]/g, escape =>
    escape.length === 2 ? escape[1] : decoder.decode(Uint8Array.from(escape.split("\\").slice(1), n => parseInt(n, 8))));
}

// 没有 ---/+++ 的二进制和纯模式变更也可能含空格。改名另有 from/to 行。
function samePath(line: string) {
  const pair = line.slice("diff --git ".length);
  const middle = (pair.length - 1) / 2;
  if (pair[middle] !== " ") return "";
  const a = unquote(pair.slice(0, middle));
  const b = unquote(pair.slice(middle + 1));
  return a.startsWith("a/") && b.startsWith("b/") && a.slice(2) === b.slice(2) ? a.slice(2) : "";
}

function fileBlock(source: string, index: number, partial: boolean) {
  const start = source.indexOf("\n@@ ");
  const header = start < 0 ? source : source.slice(0, start);
  const oldMode = /^old mode (\d+)/m.exec(header)?.[1];
  const newMode = /^new mode (\d+)/m.exec(header)?.[1];
  const binary = /^Binary files? |^GIT binary patch/m.test(header);
  const from = /^rename from (.+)$/m.exec(header)?.[1];
  const to = /^rename to (.+)$/m.exec(header)?.[1];
  const type: DiffType = from && to ? "rename" : /^new file mode /m.test(header) ? "add"
    : /^deleted file mode /m.test(header) ? "delete" : "modify";
  const side = type === "delete" ? /^--- (.+)$/m : /^\+\+\+ (.+)$/m;
  const named = side.exec(header)?.[1].replace(/\t$/, "");
  const path = to ? unquote(to) : named ? unquote(named).slice(2) : samePath(header.split("\n", 1)[0]);
  const previous = from ? unquote(from) : "";
  let additions = 0, deletions = 0, rows = 0;
  // 先计数，只有展开的文件才会创建逐行对象和 DOM 节点。
  for (let pos = start; pos >= 0 && pos < source.length - 1; pos = source.indexOf("\n", pos + 1)) {
    const marker = source[pos + 1];
    if (marker === "+") additions++;
    if (marker === "-") deletions++;
    rows++;
  }
  return { index, path, previous, type, source, partial, binary, oldMode, newMode, additions, deletions, rows };
}

export type PatchFile = ReturnType<typeof fileBlock>;

export function indexPatch(patch: string, truncated: boolean) {
  if (!patch) return [];
  const parts = patch.split(/\n(?=diff --git )/);
  return parts.map((part, i) => fileBlock(i === parts.length - 1 ? part : part + "\n", i, truncated && i === parts.length - 1));
}
