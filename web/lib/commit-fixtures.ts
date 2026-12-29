/**
 * [INPUT]: 仅限演示模式的仓库、分支与静态代码树。
 * [OUTPUT]: 含作者账号匹配和无匹配样本的演示提交、路径索引与统一补丁。
 * [POS]: 历史和提交详情的本地数据源，真实请求失败时不使用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getRepoTree, type TreeDirectory } from "./tree";
import type { CommitDetails } from "./commits";

type Snapshot = Record<string, string[]>;
type Fixture = CommitDetails & { paths: string[] };

function files(tree: TreeDirectory, prefix = "", result: Snapshot = {}): Snapshot {
  for (const [name, node] of Object.entries(tree.entries)) {
    if (node.kind === "file") result[prefix + name] = node.lines;
    else files(node, prefix + name + "/", result);
  }
  return result;
}

function sample(oid: string, parent: Fixture | null, author: string, created: string, summary: string,
  before: Snapshot, after: Snapshot, body = ""): Fixture {
  const paths = Object.keys(after).filter(path => before[path]?.join("\n") !== after[path].join("\n"));
  const patch = paths.map(path => {
    const old = before[path] ?? [];
    const next = after[path];
    let common = 0;
    while (common < old.length && old[common] === next[common]) common++;
    return [
      `diff --git a/${path} b/${path}`,
      ...(old.length ? [] : ["new file mode 100644"]),
      `--- ${old.length ? "a/" + path : "/dev/null"}`, `+++ b/${path}`,
      `@@ -${old.length ? 1 : 0},${old.length} +1,${next.length} @@`,
      ...old.slice(0, common).map(line => " " + line),
      ...old.slice(common).map(line => "-" + line), ...next.slice(common).map(line => "+" + line), "",
    ].join("\n");
  }).join("");
  return { oid, parents: parent ? [parent.oid] : [], author, created, summary,
    message: body ? summary + "\n\n" + body : summary, paths, patch, truncated: false };
}

export function fixtureHistory(owner: string, repo: string, ref?: string): Fixture[] {
  const tree = getRepoTree(owner, repo);
  if (!tree || (ref && !Object.hasOwn(tree.roots, ref))) return [];
  const main = files(tree.roots.main ?? tree.roots.trunk);
  if (owner !== "alice" || repo !== "demo") {
    return [sample((owner === "alice" ? "3b11a8e" : "ad69137").padEnd(40, "a"), null, owner,
      "1797926400", "Initialize repository", {}, main)];
  }
  const first = { ...main, "README.md": ["# OpenGit demo", "", "A minimal code host."],
    "crates/core/src/activity.rs": ["pub fn open_repo_stream(events: &[Event]) -> impl Iterator<Item = &Event> {", "    events.iter()", "}"] };
  const root = sample("a712e19".padEnd(40, "0"), null, "alice", "1797926400", "Initialize repository", {}, first);
  const tip = sample("9f3a1c2".padEnd(40, "1"), root, "Mika Ito", "1798012800", "Filter events by cursor", first, main,
    "Skip events already delivered to the client and document the stream API.");
  tip.authorLogin = "mika";
  if (ref === "main") return [tip, root];
  return [sample("e82a45f".padEnd(40, "2"), tip, "alice", "1798023600", "Resume from confirmed event",
    main, files(tree.roots["fix/stream-retry"])), tip, root];
}
