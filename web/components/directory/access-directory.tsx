/**
 * [INPUT]: 当前仓库协作者授权和引用保护规则。
 * [OUTPUT]: 协作者、继承来源和分支规则的只读面板。
 * [POS]: 仓库权限原型，不执行授权或策略变更。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

"use client";

import { useMemo, useState } from "react";
import { Check, CircleAlert, GitBranch, LockKeyhole, ShieldCheck, UsersRound } from "lucide-react";
import type { AccessGrant, RefRule } from "@/lib/directory";
import { roleNames } from "@/lib/directory";
import { Button } from "@/components/ui/button";

export function AccessDirectory({ grants, rules }: { grants: AccessGrant[]; rules: RefRule[] }) {
  const [showInherited, setShowInherited] = useState(true);
  const [showRules, setShowRules] = useState(true);
  const visible = useMemo(() => grants.filter((grant) => showInherited || !grant.inherited), [grants, showInherited]);
  return <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
    <section className="panel" aria-label="Repository collaborators">
      <header className="panel-heading"><h2 className="section-label"><UsersRound aria-hidden />Collaborators <span className="text-[var(--amber)]">{visible.length}</span></h2><Button size="sm" variant={showInherited ? "default" : "outline"} aria-pressed={showInherited} onClick={() => setShowInherited(!showInherited)}>Inherited</Button></header>
      <p className="border-b border-border px-4 py-3 text-xs leading-5 text-muted-foreground sm:px-5">Effective role is the highest of owner, organization default, team and direct grants, then constrained by the token scope.</p>
      {visible.map((grant) => <div key={grant.subject + grant.source} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-4 last:border-0 sm:px-5">
        <span className="grid size-8 place-items-center border border-border bg-background text-primary">{grant.subjectType === "team" ? <UsersRound size={16} aria-hidden /> : <LockKeyhole size={16} aria-hidden />}</span>
        <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{grant.subject}</p><p className="mt-1 text-xs text-muted-foreground">{grant.source}{grant.inherited ? " · inherited" : " · direct"}</p></div>
        <span className="border border-primary px-2 py-1 text-xs text-primary">{roleNames[grant.role]}</span>
      </div>)}
    </section>
    <section className="panel" aria-label="Branch protection rules">
      <header className="panel-heading"><h2 className="section-label"><ShieldCheck aria-hidden />Ref rules <span className="text-[var(--amber)]">{rules.length}</span></h2><Button size="sm" variant={showRules ? "default" : "outline"} aria-pressed={showRules} onClick={() => setShowRules(!showRules)}>{showRules ? "Shown" : "Hidden"}</Button></header>
      {showRules && rules.map((rule) => <details key={rule.pattern} className="group border-b border-border p-4 last:border-0" open>
        <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold"><GitBranch size={15} className="text-primary" aria-hidden /><span className="break-all">{rule.pattern}</span><span className="ml-auto border border-primary px-1.5 py-0.5 text-[10px] uppercase text-primary">{rule.status}</span></summary>
        <div className="mt-3 space-y-2 text-xs">{rule.protections.map((protection) => <p key={protection} className="flex gap-2 text-muted-foreground"><Check size={14} className="text-primary" aria-hidden />{protection}</p>)}{rule.checks.map((check) => <p key={check} className="flex gap-2 text-muted-foreground"><CircleAlert size={14} className="text-[var(--amber)]" aria-hidden />required check · {check}</p>)}</div>
      </details>)}
      {!showRules && <p className="p-5 text-sm text-muted-foreground">Rules hidden for this view.</p>}
    </section>
  </div>;
}
