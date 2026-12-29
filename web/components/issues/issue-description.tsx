/**
 * [INPUT]: 议题 Markdown 正文。
 * [OUTPUT]: 清洗后的标题、列表、任务、表格、引用、代码和安全链接。
 * [POS]: 详情页只读服务端渲染，不执行用户输入的 HTML。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import { descriptionUrl } from "@/lib/issues/description";
import styles from "./issue-description.module.css";

export function IssueDescription({ body }: { body: string }) {
  return <div className={styles.content + " p-5"}>
    <Markdown skipHtml remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}
      urlTransform={(url, key) => descriptionUrl(url, key === "src")}
      components={{
        a: ({ href, children, title }) => href ? <a href={href} title={title} rel="noreferrer nofollow">{children}</a> : <>{children}</>,
        // eslint-disable-next-line @next/next/no-img-element -- 外部图片不经应用服务器代理。
        img: ({ src, alt, title }) => src ? <img src={src} alt={alt ?? ""} title={title} loading="lazy" referrerPolicy="no-referrer" /> : <>{alt}</>,
        table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
      }}>{body}</Markdown>
  </div>;
}
