/**
 * [INPUT]: 文件路径、分支、只读文件和可选的详情链接。
 * [OUTPUT]: 完整文本的高亮源码、键盘滚动、行号和搜索行锚点，其他文件仅显示不可预览原因。
 * [POS]: 总览和代码树共用的服务端源码展示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useTranslations } from "next-intl";
import { ArrowUpRight, Download, FileCode2 } from "lucide-react";
import Link from "next/link";
import type { TreeFile } from "@/lib/tree";
import { fileLanguage, HighlightedCode } from "./highlighted-code";
import { CodeEditorToggle } from "./code-editor-toggle";

type CodeViewerProps = {
  file: TreeFile;
  owner?: string;
  repo?: string;
  path: string[];
  revision: string;
  href?: string;
  expected?: string;
};

export function CodeViewer({ file, owner, repo, path, revision, href, expected }: CodeViewerProps) {
  const t = useTranslations("repository");
  const name = path.join("/");
  if (file.unavailable) return (
    <section className="panel min-w-0 p-4 text-sm" aria-label={t("source_preview")}>
      <h2 className="break-all">{name}</h2>
      <p role="status" className="mt-3 text-[var(--amber)]">
        {file.unavailable === "truncated" ? t("file_too_large") : t("file_not_text")}
      </p>
    </section>
  );
  const pointerLines = [...file.lines];
  while (pointerLines.at(-1) === "") pointerLines.pop();
  const pointer = pointerLines[0] === "version https://git-lfs.github.com/spec/v1"
    && pointerLines.slice(1).some((line) => /^oid sha256:[0-9a-f]{64}$/.test(line))
    && pointerLines.slice(1).some((line) => /^size \d+$/.test(line))
    && pointerLines.slice(1).every((line) => /^oid sha256:[0-9a-f]{64}$/.test(line)
      || /^size \d+$/.test(line) || /^ext-[^\s]+\s+.+$/.test(line));
  const downloadHref = owner && repo ? `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/lfs?revision=${encodeURIComponent(revision)}&path=${encodeURIComponent(name)}` : undefined;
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
      {owner && repo && expected && revision && !revision.match(/^[0-9a-f]{40}$/) && <CodeEditorToggle owner={owner} repo={repo} branch={revision} path={name} initial={file.lines.join("\n")} expected={expected} />}
      {pointer && downloadHref && <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] bg-[var(--panel-2)] px-4 py-3 text-xs">
        <span className="text-[var(--amber)]">{t("lfs_pointer")}</span>
        <a href={downloadHref} download className="inline-flex items-center gap-1.5 text-[var(--green)] hover:underline"><Download size={14} aria-hidden />{t("download_lfs_file")}</a>
      </div>}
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
