/**
 * [INPUT]: 单次提交相对所选父提交的统一补丁及截断标记。
 * [OUTPUT]: 双语文件筛选、跳转、增删统计、折叠与统一或并排差异视图。
 * [POS]: 提交详情的客户端区块，react-diff-view 只解析已展开的有界文本补丁。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useMemo, useState } from "react";
import { ChevronDown, Columns2, FileDiff, ListFilter, Rows2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Decoration, Diff, Hunk, markEdits, parseDiff, tokenize, type ViewType } from "react-diff-view";
import { indexPatch, type PatchFile } from "@/lib/commit-patch";
import "react-diff-view/style/index.css";
import styles from "./commit-diff.module.css";

function Count({ additions, deletions }: { additions: number; deletions: number }) {
  const t = useTranslations("commit");
  return <span className="inline-flex shrink-0 gap-2 font-mono text-xs tabular-nums">
    <span title={t("additions", { count: additions })} className="text-primary">+{additions}</span>
    <span title={t("deletions", { count: deletions })} className="text-destructive">−{deletions}</span>
  </span>;
}

function FileBody({ file, view }: { file: PatchFile; view: ViewType }) {
  const t = useTranslations("commit");
  const parsed = useMemo(() => {
    // 超大单文件走纯文本，避免一次在主线程上创建数万行表格。
    if (file.partial || !file.path || file.binary || file.rows > 3000 || file.source.length > 256 * 1024) return;
    try { return parseDiff(file.source, view === "split" ? { nearbySequences: "zip" } : {})[0]; } catch { return; }
  }, [file, view]);
  const tokens = useMemo(() => {
    // 库按原文件行号分配数组，靠近大文件末尾的小补丁也要限制。
    if (!parsed || !file.additions || !file.deletions || file.source.length > 12000 || file.rows > 250
      || parsed.hunks.some(h => h.oldStart > 5000 || h.newStart > 5000 || h.changes.some(c => c.content.length > 500))) return;
    try {
      return tokenize(parsed.hunks, { enhancers: [markEdits(parsed.hunks, { type: "line" })] });
    } catch { return; }
  }, [file, parsed]);
  if (file.binary) return <p className="px-4 py-5 text-center text-sm text-muted-foreground">{t("binary")}</p>;
  if (!parsed || (!parsed.hunks.length && file.rows)) return <>
    <p className="px-4 py-2 text-xs text-[var(--amber)]">{t("fallback")}</p>
    <pre className="max-h-[70vh] overflow-auto p-4 text-xs">{file.source}</pre>
  </>;
  return <>
    {file.oldMode && file.newMode && <p className="px-4 py-2 text-xs">
      {t("mode")} <code>{file.oldMode} → {file.newMode}</code>
    </p>}
    {parsed.hunks.length > 0 ? <div className={styles.viewer} tabIndex={0}>
      <Diff key={view} viewType={view} diffType={file.type} hunks={parsed.hunks} tokens={tokens} optimizeSelection>
        {hunks => hunks.flatMap((hunk, i) => [
          <Decoration key={"header-" + i}><span className={styles.header}>{hunk.content}</span></Decoration>,
          <Hunk key={i} hunk={hunk} />,
        ])}
      </Diff>
      {!parsed.oldEndingNewLine && <p className="p-2 text-muted-foreground">{t("newline_old")}</p>}
      {!parsed.newEndingNewLine && <p className="p-2 text-muted-foreground">{t("newline_new")}</p>}
    </div> : !file.oldMode && <p className="p-4 text-xs text-muted-foreground">{t("no_text")}</p>}
  </>;
}

function FilePanel({ file, view, expanded }: { file: PatchFile; view: ViewType; expanded: boolean }) {
  const t = useTranslations("commit");
  const [open, setOpen] = useState(expanded);
  const target = "diff-" + file.index;
  return <article id={target} className="min-w-0 scroll-mt-20 border border-border bg-background">
    <h3>
      <button type="button" aria-expanded={open} aria-controls={target + "-body"} onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-2 bg-card px-3 py-2 text-left hover:bg-muted">
        <ChevronDown aria-hidden size={16} className={open ? "text-primary" : "-rotate-90 text-muted-foreground"} />
        <span className="min-w-0 flex-1 basis-44 font-mono text-xs leading-5 [overflow-wrap:anywhere]">
          {file.previous && <span className="text-muted-foreground"><bdi>{file.previous}</bdi> → </span>}
          <bdi>{file.path || t("unknown")}</bdi>
        </span>
        <span className="ml-auto flex items-center gap-3 text-xs text-muted-foreground">
          {!open && !expanded && <span>{t("large")}</span>}
          {t(file.type)}
          {!file.partial && !file.binary && <Count {...file} />}
        </span>
      </button>
    </h3>
    <div id={target + "-body"} hidden={!open}>{open && <FileBody file={file} view={view} />}</div>
  </article>;
}

const batchSize = 40;

export function CommitDiff({ patch, truncated }: { patch: string; truncated: boolean }) {
  const t = useTranslations("commit");
  const [view, setView] = useState<ViewType>("unified");
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(batchSize);
  const files = useMemo(() => indexPatch(patch, truncated), [patch, truncated]);
  const needle = filter.toLowerCase();
  const matches = files.filter(file => file.path.toLowerCase().includes(needle) || file.previous.toLowerCase().includes(needle));
  const visible = matches.slice(0, limit);
  const totals = matches.reduce((sum, file) => ({
    additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions,
  }), { additions: 0, deletions: 0 });
  let remaining = 900;
  const panels = visible.map(file => {
    const expanded = file.rows <= 400 && file.rows <= remaining && file.source.length <= 64 * 1024;
    if (expanded) remaining -= file.rows;
    return <FilePanel key={file.index} file={file} view={view} expanded={expanded} />;
  });
  return <section aria-label={t("changes")} className="mt-6 min-w-0">
    {truncated && <p role="status" className="mb-4 border-l-2 border-[var(--amber)] bg-card px-3 py-2 text-sm text-[var(--amber)]">{t("truncated")}</p>}
    {!files.length ? <p className="panel p-6 text-center text-sm text-muted-foreground">{t("empty")}</p> : <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <FileDiff size={17} aria-hidden />{truncated ? t("changes") : t("files", { count: matches.length })}
          </h2>
          {!truncated && <Count {...totals} />}
        </div>
        <div role="group" aria-label={t("diff_layout")} className="flex divide-x divide-border border border-border">
          {(["unified", "split"] as const).map(layout => {
            const Icon = layout === "split" ? Columns2 : Rows2;
            return <button type="button" key={layout} aria-pressed={layout === view} onClick={() => setView(layout)}
              className="inline-flex min-h-9 items-center gap-2 px-3 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-primary">
              <Icon size={15} aria-hidden />{t(layout)}
            </button>;
          })}
        </div>
      </div>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <div className="min-w-0 lg:sticky lg:top-20">
          <label className="flex min-h-9 items-center gap-2 border border-border bg-card px-3 focus-within:border-primary">
            <ListFilter aria-hidden size={15} className="text-primary" />
            <input type="search" aria-label={t("filter")} placeholder={t("filter")} spellCheck={false} value={filter}
              onChange={event => { setFilter(event.target.value); setLimit(batchSize); }}
              className="min-w-0 flex-1 text-xs focus:outline-none" />
          </label>
          <nav aria-label={t("jump")} className="mt-3 hidden max-h-[65vh] overflow-auto lg:block">
            {visible.map(file => <a key={file.index} href={"#diff-" + file.index}
              className="flex items-start gap-2 px-2 py-2 font-mono text-xs hover:bg-muted hover:text-primary">
              <span aria-hidden className={styles[file.type]}>{file.type[0].toUpperCase()}</span>
              <bdi className="[overflow-wrap:anywhere]">{file.path || t("unknown")}</bdi>
            </a>)}
          </nav>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-4">
          {panels}
          {!matches.length && <p className="panel p-6 text-center text-sm text-muted-foreground">{t("no_match")}</p>}
          {matches.length > limit && <button type="button" className="border border-border p-3 text-sm text-primary hover:bg-muted"
            onClick={() => setLimit(limit + batchSize)}>{t("more")}</button>}
        </div>
      </div>
    </>}
  </section>;
}
