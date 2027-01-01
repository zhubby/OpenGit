/**
 * [INPUT]: Issue 关系首屏投影、仓库路径和当前 Issue 写权限。
 * [OUTPUT]: 双语子任务、依赖与跨仓关联的展示、创建和解除操作。
 * [POS]: Issue 详情关系面板，所有写入经过同源 BFF 与 Rust 核心复核。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { browserWrite } from "@/lib/api/browser-write";
import type { IssueRelation } from "@/lib/issues/comments";
import { Button } from "@/components/ui/button";

const field = "w-full border border-border bg-background p-2 text-sm";

export function IssueRelations({ owner, repo, number, initial, canEdit }: { owner: string; repo: string; number: string; initial: IssueRelation[]; canEdit: boolean }) {
  const t = useTranslations("issues");
  const [relations, setRelations] = useState(initial);
  const [relation, setRelation] = useState("related");
  const [other, setOther] = useState("");
  const [target, setTarget] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function reload() {
    const response = await fetch(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(number)}/relations`, { cache: "no-store" });
    const payload = await response.json() as { data?: { relations?: IssueRelation[] } };
    if (!response.ok || !payload.data?.relations) throw new Error();
    setRelations(payload.data.relations);
  }

  async function change(item: { relation: string; other: string; target?: string; sourceRepo?: string; sourceNumber?: string }, remove = false) {
    if (pending) return;
    setPending(true); setError("");
    try {
      await browserWrite(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(number)}/relations`, remove ? "DELETE" : "POST", item);
      await reload();
      if (!remove) { setOther(""); setTarget(""); }
    } catch { setError(t("relation_action_failed")); }
    finally { setPending(false); }
  }

  return <section className="panel" aria-label={t("relations_title")}>
    <div className="panel-heading"><h2 className="section-label">{t("relations_title")}</h2></div>
    <div className="divide-y divide-border">
      {relations.map((item, index) => { const currentIsSource = item.current === true; const peerRepo = currentIsSource ? item.targetPath ?? item.target : item.repoPath ?? item.repo; const peerNumber = currentIsSource ? item.other : item.number; return <div key={`${item.relation}-${item.repo}-${item.number}-${item.target}-${item.other}-${index}`} className="flex flex-wrap items-center gap-2 p-4 text-sm">
        <span className="text-primary">{t(`relation_${item.relation}`)}</span>
        <span className="font-mono text-xs">{peerRepo || `${owner}/${repo}`}#{peerNumber}</span>
        {canEdit && <Button size="sm" variant="ghost" disabled={pending} onClick={() => void change({ relation: item.relation, target: item.target, other: item.other, sourceRepo: item.repo, sourceNumber: item.number }, true)}>{t("remove_relation")}</Button>}
      </div>; })}
      {!relations.length && <p className="p-4 text-sm text-muted-foreground">{t("no_relations")}</p>}
    </div>
    {canEdit && <form className="grid gap-2 border-t border-border p-4 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_auto]" onSubmit={event => { event.preventDefault(); if (/^[1-9][0-9]*$/.test(other)) void change({ relation, target, other }); }}>
      <label className="sr-only" htmlFor="issue-relation-type">{t("relation_type")}</label>
      <select id="issue-relation-type" className={field} value={relation} onChange={event => setRelation(event.target.value)}><option value="related">{t("relation_related")}</option><option value="subtask">{t("relation_subtask")}</option><option value="depends-on">{t("relation_depends-on")}</option></select>
      <label className="sr-only" htmlFor="issue-relation-target">{t("relation_target")}</label>
      <input id="issue-relation-target" className={field} value={target} onChange={event => setTarget(event.target.value)} placeholder={t("relation_target_placeholder")} />
      <label className="sr-only" htmlFor="issue-relation-number">{t("relation_number")}</label>
      <input id="issue-relation-number" className={field} inputMode="numeric" pattern="[1-9][0-9]*" required value={other} onChange={event => setOther(event.target.value)} placeholder={t("relation_number_placeholder")} />
      <Button type="submit" disabled={pending || !/^[1-9][0-9]*$/.test(other)}>{t("add_relation")}</Button>
    </form>}
    {error && <p role="alert" className="p-4 text-sm text-destructive">{error}</p>}
  </section>;
}
