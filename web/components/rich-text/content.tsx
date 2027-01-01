/**
 * [INPUT]: 议题、合并请求、发布或 Wiki 的 Markdown 正文。
 * [OUTPUT]: 清洗后的标题、列表、任务、表格、引用、代码、安全链接与双语脚注。
 * [POS]: 详情页和 Wiki 预览只读渲染，不执行用户输入的 HTML。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useTranslations } from "next-intl";
import { footnoteOptions } from "./footnotes";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { descriptionUrl } from "@/lib/rich-text-url";
import styles from "./rich-text.module.css";

export function RichText({ body }: { body: string }) {
  const t = useTranslations("richText");
  return <div className={styles.content + " p-5"}>
    <Markdown remarkRehypeOptions={footnoteOptions(t)} skipHtml remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}
      urlTransform={(url, key, node) => {
        const safe = descriptionUrl(url, key === "src");
        // 清洗器在生成的 id 前再加一次前缀，仅同步脚注链接，不改正文中的站内链接。
        if (safe?.startsWith("#") && (node.properties.dataFootnoteRef != null || node.properties.dataFootnoteBackref != null)) {
          return "#" + defaultSchema.clobberPrefix + safe.slice(1);
        }
        return safe;
      }}
      components={{
        a: ({ href, children, title, id, "aria-label": label, "aria-describedby": description }) => href
          ? <a href={href} title={title} id={id} aria-label={label} aria-describedby={description} rel="noreferrer nofollow">{children}</a>
          : <>{children}</>,
        // eslint-disable-next-line @next/next/no-img-element -- 外部图片不经应用服务器代理。
        img: ({ src, alt, title }) => src ? <img src={src} alt={alt ?? ""} title={title} loading="lazy" referrerPolicy="no-referrer" /> : <>{alt}</>,
        table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
      }}>{body}</Markdown>
  </div>;
}
