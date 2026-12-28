/**
 * [INPUT]: 仓库默认分支的代码统计快照。
 * [OUTPUT]: 代码统计页标题、语言分布、文件与行数、提交增删趋势。
 * [POS]: 仓库代码统计标签页的服务端展示组件，不执行代码扫描。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { BarChart3, FileCode2, GitCommitHorizontal, Plus, Minus } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { RepositoryCodeStats } from "@/lib/opengit/data-source";

function integer(value: string): string {
  try { return Number(BigInt(value)).toLocaleString(); } catch { return "0"; }
}
function bytes(value: string): string {
  try {
    const amount = Number(BigInt(value));
    if (amount < 1024) return `${amount} B`;
    if (amount < 1024 * 1024) return `${(amount / 1024).toFixed(1)} KB`;
    if (amount < 1024 * 1024 * 1024) return `${(amount / (1024 * 1024)).toFixed(1)} MB`;
    return `${(amount / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  } catch { return "0 B"; }
}

export async function RepositoryCodeStats({ stats }: { stats: RepositoryCodeStats }) {
  const t = await getTranslations("repository");
  const totalFiles = Math.max(1, Number(stats.files) || 1);
  const languages = [...stats.languages].sort((a, b) => Number(b.files) - Number(a.files));
  const trend = stats.trend.slice(-8);
  const maxTrend = Math.max(1, ...trend.map(item => Number(item.additions) + Number(item.deletions)));
  return <section className="panel" aria-labelledby="repository-code-stats-heading">
    <div className="panel-heading">
      <h1 id="repository-code-stats-heading" className="section-label"><BarChart3 size={16} aria-hidden />{t("code_statistics")}</h1>
      <span className="break-all text-xs text-muted-foreground">{stats.branch}</span>
    </div>
    <div className="grid grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-4">
      <div className="bg-card p-4"><p className="text-xs text-muted-foreground">{t("code_files")}</p><p className="mt-1 text-lg font-semibold">{integer(stats.files)}</p></div>
      <div className="bg-card p-4"><p className="text-xs text-muted-foreground">{t("code_lines")}</p><p className="mt-1 text-lg font-semibold">{integer(stats.lines)}</p></div>
      <div className="bg-card p-4"><p className="text-xs text-muted-foreground">{t("code_size")}</p><p className="mt-1 text-lg font-semibold">{bytes(stats.bytes)}</p></div>
      <div className="bg-card p-4"><p className="text-xs text-muted-foreground">{t("code_commits")}</p><p className="mt-1 text-lg font-semibold">{integer(trend.reduce((sum, item) => sum + (Number(item.commits) || 0), 0).toString())}</p></div>
    </div>
    <div className="grid gap-5 p-4 sm:p-5 lg:grid-cols-2">
      <div>
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">{t("language_distribution")}</h2>
        <div className="space-y-3">
          {languages.length ? languages.map(language => {
            const percent = Math.min(100, Math.max(2, Math.round((Number(language.files) / totalFiles) * 100)));
            return <div key={language.language}>
              <div className="mb-1 flex items-center justify-between gap-3 text-sm"><span>{language.language}</span><span className="text-xs text-muted-foreground">{integer(language.files)} · {percent}%</span></div>
              <div className="h-1.5 bg-muted"><div className="h-full bg-primary" style={{ width: `${percent}%` }} /></div>
            </div>;
          }) : <p className="text-sm text-muted-foreground">{t("no_code_statistics")}</p>}
        </div>
      </div>
      <div>
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">{t("commit_trend")}</h2>
        {trend.length ? <div className="flex h-24 items-end gap-2 border-b border-border pb-1" aria-label={t("commit_trend")}>{trend.map((item, index) => {
          const added = Number(item.additions) || 0;
          const deleted = Number(item.deletions) || 0;
          return <div key={`${item.start}-${index}`} className="flex min-w-0 flex-1 items-end gap-0.5" title={`+${added} / -${deleted}`}>
            <span className="min-h-1 flex-1 bg-primary/75" style={{ height: `${Math.max(4, Math.round((added / maxTrend) * 100))}%` }} />
            <span className="min-h-1 flex-1 bg-[var(--amber)]/75" style={{ height: `${Math.max(4, Math.round((deleted / maxTrend) * 100))}%` }} />
          </div>;
        })}</div> : <p className="text-sm text-muted-foreground">{t("no_commit_trend")}</p>}
        <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted-foreground"><span className="inline-flex items-center gap-1"><Plus size={13} className="text-primary" aria-hidden />{integer(stats.additions)}</span><span className="inline-flex items-center gap-1"><Minus size={13} className="text-[var(--amber)]" aria-hidden />{integer(stats.deletions)}</span><span className="inline-flex items-center gap-1"><GitCommitHorizontal size={13} aria-hidden />{t("commit_changes")}</span><span className="inline-flex items-center gap-1"><FileCode2 size={13} aria-hidden />{integer(stats.textFiles)} {t("text_files")}</span></div>
      </div>
    </div>
    {(stats.sampled || stats.truncated) && <p className="border-t border-border px-4 py-3 text-xs text-[var(--amber)] sm:px-5">{t("code_statistics_limited")}</p>}
  </section>;
}
