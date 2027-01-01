/**
 * [INPUT]: 仓库位置、默认分支、根目录 README 文件名和原文。
 * [OUTPUT]: 经过清洗的 GFM 正文、标题锚点、双语脚注、仓内链接、鉴权图片和着色的代码块。
 * [POS]: 仓库概览服务端组件，仓库内容不作为可执行 HTML 或客户端脚本。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { getTranslations } from "next-intl/server";
import { footnoteOptions } from "./rich-text/footnotes";
import { defaultUrlTransform, MarkdownAsync, type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import { isSafeTreePath, treeHref } from "@/lib/tree";
import { HighlightedCode } from "./highlighted-code";
import styles from "./repository-readme.module.css";

type Location = { owner: string; repo: string; revision: string; filename: string };

// 保留 README 常用排版，避免原始 HTML 指定焦点、快捷键、任意样式或其他图片源。
const schema = {
  ...defaultSchema,
  tagNames: defaultSchema.tagNames?.filter(name => name !== "source"),
  attributes: {
    ...defaultSchema.attributes,
    "*": ["id", "title", "align", "dir", "lang"],
    img: ["src", "alt", "width", "height"],
    input: [...(defaultSchema.attributes?.input ?? []), "checked"],
    ol: [...(defaultSchema.attributes?.ol ?? []), "start"],
    td: ["rowSpan", "colSpan"],
    th: ["rowSpan", "colSpan", "scope"],
  },
};

function readmeUrl(raw: string, key: string, { owner, repo, revision, filename }: Location) {
  const url = defaultUrlTransform(raw.trim());
  const image = key === "src";
  if (!url || (!image && key !== "href") || /[\\\p{Cc}]/u.test(url) || url.startsWith("//")) return;
  if (/^https:\/\//i.test(url) || (!image && /^(?:http:\/\/|mailto:)/i.test(url))) return url;
  if (/^[a-z][\w+.-]*:/i.test(url)) return;

  const hash = url.indexOf("#");
  const fragment = hash < 0 ? "" : url.slice(hash);
  const pathname = (hash < 0 ? url : url.slice(0, hash)).split("?")[0];
  const path: string[] = [];
  try {
    for (const encoded of pathname.split("/")) {
      const part = decodeURIComponent(encoded);
      if (!part || part === ".") continue;
      if (part === "..") {
        if (!path.pop()) return;
      } else path.push(part);
    }
  } catch { return; }
  if (!isSafeTreePath(path)) return;
  if (image) {
    if (!path.length) return;
    const query = new URLSearchParams({ revision, path: path.join("/") });
    return `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/image?${query}`;
  }
  // rehype-sanitize 为所有 id 加前缀，避免与站点控件及源码行号冲突。
  if (fragment && (!pathname || (path.length === 1 && path[0] === filename && !/^#L\d+$/.test(fragment)))) {
    return `#${defaultSchema.clobberPrefix}${fragment.slice(1)}`;
  }
  return treeHref(owner, repo, path, revision) + fragment;
}

const components: Components = {
  // 仓库名称已是页面一级标题。
  h1: "h2", h2: "h3", h3: "h4", h4: "h5", h5: "h6",
  a({ href, children, title, id, "aria-label": label, "aria-describedby": description }) {
    return <a href={href} id={id} title={title} aria-label={label} aria-describedby={description} rel="nofollow noreferrer">{children}</a>;
  },
  img({ src, alt, title, width, height }) {
    if (typeof src !== "string" || !src) return alt || null;
    // 仓内图片需浏览器携带本人会话，不能交给 Next.js 图片优化服务代取。
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={alt ?? ""} title={title} width={width} height={height} loading="lazy" referrerPolicy="no-referrer" />;
  },
  pre({ node, children }) {
    const code = node?.children.length === 1 && node.children[0];
    if (!code || code.type !== "element" || code.tagName !== "code" || code.children.length !== 1
      || code.children[0].type !== "text") return <pre tabIndex={0}>{children}</pre>;
    const language = /\blanguage-(\S+)/.exec(String(code.properties.className ?? ""))?.[1] ?? "";
    const lines = code.children[0].value.replace(/\n$/, "").split("\n");
    return <pre tabIndex={0}><code><HighlightedCode lines={lines} language={language} /></code></pre>;
  },
};

export async function RepositoryReadme({ source, ...location }: Location & { source: string }) {
  const plain = <pre className={styles.plain} tabIndex={0}>{source}</pre>;
  if (source.length > 256 * 1024) return plain;
  const t = await getTranslations("richText");
  const content = await MarkdownAsync({
    remarkRehypeOptions: footnoteOptions(t),
    children: source,
    remarkPlugins: [remarkGfm],
    rehypePlugins: [rehypeRaw, rehypeSlug, [rehypeSanitize, schema]],
    urlTransform: (url, key) => readmeUrl(url, key, location),
    components,
  }).catch(() => plain);
  return <div className={styles.body}>{content}</div>;
}
