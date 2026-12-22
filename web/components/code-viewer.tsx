/**
 * [INPUT]: 文件路径、分支、只读文件和可选的详情链接。
 * [OUTPUT]: 当前语言的服务端高亮源码区，保留键盘滚动、独立行号和搜索行锚点。
 * [POS]: 总览和代码树共用的服务端源码展示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useTranslations } from "next-intl";
import { ArrowUpRight, FileCode2 } from "lucide-react";
import Link from "next/link";
import type { TreeFile } from "@/lib/tree";
import { fileLanguage, HighlightedCode } from "./highlighted-code";

type CodeViewerProps = {
  file: TreeFile;
  path: string[];
  revision: string;
  href?: string;
};

export function CodeViewer({ file, path, revision, href }: CodeViewerProps) {
  const t = useTranslations("repository");
  const name = path.join("/");
  return (
    <section className="panel min-w-0" aria-label={t("source_preview")}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm">
          <FileCode2 aria-hidden="true" className="size-4 shrink-0 text-[var(--blue)]" />
          {href ? (
            <Link href={href} className="flex min-w-0 items-center gap-2 text-[var(--green)] hover:underline">
              <span className="break-all">{name}</span>
              <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
            </Link>
          ) : <span className="break-all">{path.at(-1)}</span>}
        </h2>
        <span className="break-all text-xs text-[var(--muted)]">oid {file.oid}</span>
      </header>
      <div
        role="region"
        aria-label={t("source_of", {name})}
        tabIndex={0}
        className="overflow-x-auto bg-[var(--ink)] text-[12px] leading-6 focus-visible:outline-2 focus-visible:outline-[var(--green)]"
      >
        <pre className="flex w-max min-w-full font-mono">
          <span aria-hidden="true" className="select-none border-r border-[var(--line)] px-3 py-4 text-right text-[var(--muted)]">
            {file.lines.map((_, index) => index + 1).join("\n")}
          </span>
          <code className="px-4 py-4 text-[var(--text)]">
            <HighlightedCode lines={file.lines} language={fileLanguage(path.at(-1) ?? "")} numbered />
          </code>
        </pre>
      </div>
      <footer className="flex flex-wrap justify-between gap-2 border-t border-[var(--line)] px-4 py-3 text-xs text-[var(--muted)]">
        <span className="break-all">refs/heads/{revision}</span>
        <span>{t("lines_readonly", {count: file.lines.length})}</span>
      </footer>
    </section>
  );
}
