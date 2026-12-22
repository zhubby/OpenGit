/**
 * [INPUT]: 静态仓库、分支和路径片段。
 * [OUTPUT]: 对应分支的只读目录、源码、Markdown README 和可往返的浏览地址。
 * [POS]: 总览和代码树共用的演示数据，后续由 ReadCode 响应替换。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type TreeFile = {
  kind: "file";
  oid: string;
  lines: string[];
};

export type TreeDirectory = {
  kind: "directory";
  entries: Record<string, TreeNode>;
};

export type TreeNode = TreeFile | TreeDirectory;

export type RepoTree = {
  previewPath: string[];
  roots: Record<string, TreeDirectory>;
};

function file(oid: string, ...lines: string[]): TreeFile {
  return { kind: "file", oid, lines };
}

function directory(entries: Record<string, TreeNode>): TreeDirectory {
  return { kind: "directory", entries };
}

const demoActivity = file("9f3a1c2",
  "/// Stream events after the last received ID.",
  "pub fn open_repo_stream(",
  "    events: &[Event],",
  "    last_id: u64,",
  ") -> impl Iterator<Item = &Event> {",
  "    events.iter().filter(move |e| e.id > last_id)",
  "}",
);

const retryActivity = file("e82a45f",
  "/// Resume from the last confirmed event.",
  "pub fn open_repo_stream(",
  "    events: &[Event],",
  "    cursor: Cursor,",
  ") -> impl Iterator<Item = &Event> {",
  "    let confirmed_id = cursor.confirmed_id;",
  "    events.iter().filter(move |e| e.id > confirmed_id)",
  "}",
);

function demoRoot(activity: TreeFile, readme: TreeFile): TreeDirectory {
  return directory({
    ".github": directory({
      ISSUE_TEMPLATE: directory({
        "bug.md": file("0a91c77", "# Bug report", "", "## Reproduction", "", "## Expected behavior"),
      }),
    }),
    crates: directory({
      core: directory({
        src: directory({ "activity.rs": activity }),
      }),
    }),
    docs: directory({
      "architecture.md": file("c4d2190", "# OpenGit architecture", "",
        "The control plane owns authorization and event persistence."),
    }),
    proto: directory({
      "opengit.proto": file("fe7124a", 'syntax = "proto3";', "", "package opengit.v1;", "", "service OpenGit {}"),
    }),
    "README.md": readme,
  });
}

const trees: Record<string, RepoTree> = {
  "alice/demo": {
    previewPath: ["crates", "core", "src", "activity.rs"],
    roots: {
      main: demoRoot(demoActivity, file("c627a10", "# OpenGit demo", "",
        "A small code host that feels like home.", "",
        "Browse the [Rust event stream](crates/core/src/activity.rs#L2) or switch to `fix/stream-retry` to see how the client resumes after a disconnect.")),
      "fix/stream-retry": demoRoot(retryActivity, file("b12e6a1", "# OpenGit demo", "",
        "This branch resumes the stream from the last event the client confirmed.")),
    },
  },
  "alice/terminal-ui": {
    previewPath: ["src", "components", "terminal.tsx"],
    roots: {
      trunk: directory({
        src: directory({
          components: directory({
            "terminal.tsx": file("3b11a8e",
              "export function Terminal() {",
              '  return <main data-mode="pixel" />;',
              "}"),
          }),
        }),
        "package.json": file("81d0c21", "{", '  "name": "terminal-ui",', '  "private": true', "}"),
        "README.md": file("18fc291", "# terminal-ui", "",
          "Pixel interfaces for serious tools.", "",
          "A collection of **React components** for building terminal layouts with keyboard navigation.", "",
          "[Usage](#usage) · [Component source](./src/components/terminal.tsx)", "",
          "## Usage", "", "```tsx", 'import { Terminal } from "./src/components/terminal";', "",
          "export default function App() {", "  return <Terminal />;", "}", "```", "",
          "| Component | Output |", "| --- | --- |", '| `Terminal` | `<main data-mode="pixel" />` |'),
      }),
    },
  },
  "infra/opengit-docs": {
    previewPath: ["docs", "operations.md"],
    roots: {
      main: directory({
        "README.md": file("ad69137", "# OpenGit docs", "",
          "Operations, policy, and the long way around.", "",
          "Start with the [operations guide](docs/operations.md) for backup checks and recovery drills."),
        docs: directory({
          "operations.md": file("7e4c1b0", "# Operations", "",
            "Keep recovery steps explicit and observable.", "",
            "1. Check the latest backup.",
            "2. Restore to an isolated directory.",
            "3. Verify repository references."),
        }),
      }),
    },
  },
};

export function getRepoTree(owner: string, name: string): RepoTree | undefined {
  return trees[`${owner}/${name}`];
}

export function getTreeRoot(tree: RepoTree, ref: string): TreeDirectory | undefined {
  return Object.hasOwn(tree.roots, ref) ? tree.roots[ref] : undefined;
}

export function isSafeTreePath(path: string[]): boolean {
  // Next.js 已对每个段做过 URL 解码，此处拒绝分隔符和控制字符。
  return path.every((segment) => (
    segment.length > 0 && segment !== "." && segment !== ".."
    && !/[\\/\p{Cc}]/u.test(segment)
  ));
}

export function findTreeNode(root: TreeDirectory, path: string[]): TreeNode | undefined {
  if (!isSafeTreePath(path)) return undefined;
  let current: TreeNode = root;
  for (const segment of path) {
    if (current.kind !== "directory" || !Object.hasOwn(current.entries, segment)) return undefined;
    current = current.entries[segment];
  }
  return current;
}

export function treeHref(owner: string, repo: string, path: string[], ref: string): string {
  const parts = [owner, repo, "tree", ...path].map(encodeURIComponent);
  return `/repos/${parts.join("/")}?ref=${encodeURIComponent(ref)}`;
}
