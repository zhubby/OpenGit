/**
 * [INPUT]: 静态版本、说明和资产摘要演示数据。
 * [OUTPUT]: 按仓库和安全标签键读取 Release 的纯查询函数。
 * [POS]: 未接入 BFF 前的发布数据边界，不执行浏览器下载。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type ReleaseAsset = {
  name: string;
  size: string;
  sha256: string;
  mediaType: string;
};

export type Release = {
  repo: string;
  tag: string;
  key: string;
  title: string;
  author: string;
  created: string;
  prerelease: boolean;
  body: string;
  assets: ReleaseAsset[];
};

export type ReleaseLink = { href: string; label: string; detail: string };

export const releaseKey = (tag: string) => Buffer.from(tag, "utf8").toString("base64url");

const releases: Release[] = [
  {
    repo: "alice/demo",
    tag: "v1.7.0",
    key: releaseKey("v1.7.0"),
    title: "Resource explorer",
    author: "alice",
    created: "2 days ago",
    prerelease: false,
    body: "A stable release with the OpenGit terminal login, bilingual Web workflows, and a resource explorer powered by the header search.",
    assets: [
      { name: "opengit-v1.7.0-aarch64-unknown-linux-gnu.tar.gz", size: "18.4 MiB", sha256: "3a8b…ef11", mediaType: "application/gzip" },
      { name: "SHA256SUMS", size: "1.2 KiB", sha256: "b02c…a77d", mediaType: "text/plain" },
    ],
  },
  {
    repo: "alice/demo",
    tag: "v1.6.1",
    key: releaseKey("v1.6.1"),
    title: "Stable relay",
    author: "mika",
    created: "3 weeks ago",
    prerelease: false,
    body: "The stable single-node release with SQLite migrations, SSH transport, and the OpenGit CLI.",
    assets: [
      { name: "opengit-v1.6.1-x86_64-unknown-linux-gnu.tar.gz", size: "17.9 MiB", sha256: "9e00…0a2f", mediaType: "application/gzip" },
      { name: "opengit-v1.6.1-aarch64-unknown-linux-gnu.tar.gz", size: "16.8 MiB", sha256: "00ab…9f21", mediaType: "application/gzip" },
      { name: "SHA256SUMS", size: "2.1 KiB", sha256: "e8d3…ca90", mediaType: "text/plain" },
    ],
  },
];

export function releasesForRepo(repo: string): Release[] {
  return releases.filter((item) => item.repo === repo);
}

export function findRelease(repo: string, encodedTag: string): Release | undefined {
  return releases.find((item) => item.repo === repo && item.key === encodedTag);
}

export const releaseLinks: ReleaseLink[] = releases.map(item => ({
  href: `/repos/${item.repo}/releases/${item.key}`,
  label: item.tag + " " + item.title,
  detail: item.repo + " · release",
}));
