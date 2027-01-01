/**
 * [INPUT]: 真实仓库有效权限来源、协作者、默认规则与引用保护规则。
 * [OUTPUT]: 双语授权来源、路径规则摘要及权限面板，管理员可管理授权、核对写入和维护完整规则，读者可查询生效策略。
 * [POS]: 仓库授权和分支规则真实交互，不改变后端角色与策略契约。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import type { DefaultRules, PathRule, RepositoryAccess, Rule } from "@/lib/access/contracts";
import { Button } from "@/components/ui/button";
import { Field, Roles, SaveButton, ConfirmRemoval, fieldClass, useAccessMutation } from "./forms";
const emptyRule: Rule = { pattern: "refs/heads/main", requireMr: false, approvals: "0", checks: [], resolveThreads: false, denyForce: false, denyDelete: false, pushAllow: [], mergeAllow: [], upToDate: false, signed: false, codeowners: false, mergeChecks: [] };
const booleanKeys = ["requireMr", "resolveThreads", "denyForce", "denyDelete", "upToDate", "signed", "codeowners"] as const;
const listKeys = ["checks", "mergeChecks", "pushAllow", "mergeAllow"] as const;
function CollaboratorForm({ path }: { path: string }) {
  const t = useTranslations("directory"); const mutation = useAccessMutation(); const [type, setType] = useState("login"); const [subject, setSubject] = useState(""); const [role, setRole] = useState("1");
  return <form className="panel grid min-w-0 gap-4 p-5" aria-label={t("manage_collaborators")} onSubmit={event => { event.preventDefault(); void mutation.mutate(`${path}/collaborators`, "PATCH", { [type]: subject, role }); }}><h2 className="section-label">{t("manage_collaborators")}</h2><Field label={t("subject_type")}><select className={fieldClass} value={type} onChange={event => setType(event.target.value)}><option value="login">{t("person")}</option><option value="team">{t("team")}</option></select></Field><Field label={t(type === "team" ? "team_name" : "login")}><input required maxLength={80} className={fieldClass} value={subject} onChange={event => setSubject(event.target.value)} /></Field><Field label={t("role")}><Roles value={role} onChange={setRole} allowRemove /></Field><ConfirmRemoval key={role} required={role === "0"} />{mutation.feedback}<SaveButton pending={mutation.pending} disabled={mutation.blocked} /></form>;
}
function DefaultRulesForm({ path, defaults }: { path: string; defaults: DefaultRules }) {
  const t = useTranslations("directory"); const mutation = useAccessMutation(); const [value, setValue] = useState(defaults); const [checks, setChecks] = useState(defaults.checks.join("\n"));
  return <form className="panel grid min-w-0 gap-4 p-5" aria-label={t("default_protection")} onSubmit={event => { event.preventDefault(); void mutation.mutate(`${path}/rules`, "PATCH", { ...value, checks: checks.split(/\s+/).filter(Boolean) }); }}><h2 className="section-label">{t("default_protection")}</h2>{(["requireMr", "resolveThreads", "protectTags"] as const).map(key => <label key={key} className="flex gap-2 text-xs"><input type="checkbox" checked={value[key]} onChange={event => setValue({ ...value, [key]: event.target.checked })} />{t("rule_" + key)}</label>)}<Field label={t("approvals")}><input type="number" min="0" max="100" required className={fieldClass} value={value.approvals} onChange={event => setValue({ ...value, approvals: event.target.value })} /></Field><Field label={t("rule_checks")}><textarea rows={3} className={fieldClass} value={checks} onChange={event => setChecks(event.target.value)} /></Field>{mutation.feedback}<SaveButton pending={mutation.pending} disabled={mutation.blocked} /></form>;
}
function RuleEditor({ path, initial, canManage }: { path: string; initial: Rule; canManage: boolean }) {
  const t = useTranslations("directory"); const mutation = useAccessMutation(); const [value, setValue] = useState(initial); const [remove, setRemove] = useState(false);
  const [lists, setLists] = useState(Object.fromEntries(listKeys.map(key => [key, initial[key].join("\n")])) as Record<typeof listKeys[number], string>);
  return <form className="grid min-w-0 gap-4 p-5" aria-label={t("edit_ref_rule", { pattern: initial.pattern })} onSubmit={event => { event.preventDefault(); void mutation.mutate(`${path}/rules`, "PUT", remove ? { pattern: value.pattern, remove: true } : { ...value, ...Object.fromEntries(listKeys.map(key => [key, lists[key].split(/\s+/).filter(Boolean)])) }); }}><Field label={t("ref_pattern")}><input required maxLength={256} readOnly={!canManage} className={fieldClass} value={value.pattern} onChange={event => setValue({ ...value, pattern: event.target.value })} /></Field><fieldset disabled={!canManage || mutation.pending || remove} className="grid min-w-0 gap-4"><Field label={t("approvals")}><input required type="number" min="0" max="100" className={fieldClass} value={value.approvals} onChange={event => setValue({ ...value, approvals: event.target.value })} /></Field><div className="grid gap-3 sm:grid-cols-2">{booleanKeys.map(key => <label key={key} className="flex gap-2 text-xs"><input type="checkbox" checked={value[key]} onChange={event => setValue({ ...value, [key]: event.target.checked })} />{t("rule_" + key)}</label>)}</div>{listKeys.map(key => <Field key={key} label={t("rule_" + key)}><textarea className={fieldClass} rows={2} value={lists[key]} onChange={event => setLists({ ...lists, [key]: event.target.value })} /></Field>)}</fieldset>{canManage && <><label className="flex gap-2 text-xs text-destructive"><input type="checkbox" checked={remove} onChange={event => setRemove(event.target.checked)} />{t("remove_rule")}</label><ConfirmRemoval key={String(remove)} required={remove} />{mutation.feedback}<SaveButton pending={mutation.pending} disabled={mutation.blocked} /></>}</form>;
}
function PolicyLookup({ path }: { path: string }) {
  const t = useTranslations("directory"); const [ref, setRef] = useState("refs/heads/main"); const [pending, setPending] = useState(false); const [error, setError] = useState(false); const [policy, setPolicy] = useState<Record<string, unknown> | null>(null);
  async function lookup() {
    if (pending) return; setPending(true); setError(false); setPolicy(null);
    try { const response = await fetch(`${path}?${new URLSearchParams({ ref })}`, { cache: "no-store" }); const payload = await response.json(); if (!response.ok) throw new Error(); setPolicy(payload.data.policy); } catch { setError(true); } finally { setPending(false); }
  }
  return <form className="panel grid min-w-0 gap-4 p-5" aria-label={t("effective_ref_policy")} onSubmit={event => { event.preventDefault(); void lookup(); }}><h2 className="section-label">{t("effective_ref_policy")}</h2><Field label={t("full_reference")}><input required className={fieldClass} value={ref} onChange={event => setRef(event.target.value)} /></Field><Button type="submit" disabled={pending}>{t("query_policy")}</Button>{error && <p role="alert" className="text-sm text-destructive">{t("access_unavailable")}</p>}{policy && <div className="grid gap-3 text-xs"><p>{t("policy_notice")}</p>{["pushAccess", "mergeAccess", "requireMr", "denyForce", "denyDelete", "signed", "codeowners", "resolveThreads", "upToDate", "publishedTag"].map(key => <p key={key}>{t("policy_" + key)} · {t(policy[key] ? "yes" : "no")}</p>)}<p>{t("approvals")} · {String(policy.approvals)}</p><p className="break-all">{t("rule_checks")} · {(policy.checks as string[]).join(" · ") || t("none")}</p><p className="break-all">{t("rule_mergeChecks")} · {(policy.mergeChecks as string[]).join(" · ") || t("none")}</p></div>}</form>;
}
function PathRuleForm({ path, initial, canManage }: { path: string; initial?: PathRule; canManage: boolean }) {
  const t = useTranslations("directory"); const mutation = useAccessMutation();
  const [value, setValue] = useState<PathRule>(initial ?? { repo: "", pattern: "src/**", subject: "*", action: "read", effect: "deny", priority: "0" });
  const [remove, setRemove] = useState(false);
  return <form className="grid gap-3 border-t border-border p-4" aria-label={t("path_rule")} onSubmit={event => { event.preventDefault(); void mutation.mutate(`${path}/path-rules`, "PUT", { ...value, priority: value.priority, remove }); }}>
    <div className="grid gap-3 sm:grid-cols-2"><Field label={t("path_pattern")}><input required className={fieldClass} value={value.pattern} onChange={event => setValue({ ...value, pattern: event.target.value })} readOnly={!canManage} /></Field><Field label={t("path_subject")}><input required className={fieldClass} value={value.subject} onChange={event => setValue({ ...value, subject: event.target.value })} readOnly={!canManage} /></Field><Field label={t("path_action")}><select className={fieldClass} value={value.action} onChange={event => setValue({ ...value, action: event.target.value })} disabled={!canManage}><option value="read">{t("path_read")}</option><option value="write">{t("path_write")}</option></select></Field><Field label={t("path_effect")}><select className={fieldClass} value={value.effect} onChange={event => setValue({ ...value, effect: event.target.value })} disabled={!canManage}><option value="allow">{t("path_allow")}</option><option value="deny">{t("path_deny")}</option></select></Field><Field label={t("path_priority")}><input type="number" min="-1000" max="1000" className={fieldClass} value={value.priority} onChange={event => setValue({ ...value, priority: event.target.value })} readOnly={!canManage} /></Field></div>
    {canManage && <><label className="flex gap-2 text-xs text-destructive"><input type="checkbox" checked={remove} onChange={event => setRemove(event.target.checked)} />{t("remove_rule")}</label><ConfirmRemoval required={remove} />{mutation.feedback}<SaveButton pending={mutation.pending} disabled={mutation.blocked} /></>}
  </form>;
}
export function PathRuleSummary({ rule }: { rule: Pick<PathRule, "action" | "effect" | "pattern" | "subject"> }) {
  const t = useTranslations("directory");
  const effect = rule.effect === "allow" ? t("path_allow") : rule.effect === "deny" ? t("path_deny") : t("unknown_rule");
  const action = rule.action === "read" ? t("path_read") : rule.action === "write" ? t("path_write") : t("unknown_rule");
  return <>{effect} · {action} · {rule.pattern} · {rule.subject}</>;
}

function PathRulesPanel({ path, canManage }: { path: string; canManage: boolean }) {
  const t = useTranslations("directory"); const [rules, setRules] = useState<PathRule[]>([]); const [loaded, setLoaded] = useState(false);
  async function load() { const response = await fetch(`${path}/path-rules`, { cache: "no-store" }); const body = await response.json(); if (response.ok) { setRules(body.data?.rules ?? []); setLoaded(true); } }
  return <section className="panel" aria-label={t("path_rules")}><header className="panel-heading"><h2 className="section-label">{t("path_rules")}</h2><Button size="sm" onClick={() => void load()}>{loaded ? t("refresh") : t("load_rules")}</Button></header>{loaded && rules.map((rule, index) => <details key={`${rule.pattern}:${rule.subject}:${rule.action}:${index}`} open><summary className="cursor-pointer border-t border-border p-4 text-sm text-primary"><PathRuleSummary rule={rule} /></summary><PathRuleForm path={path} initial={rule} canManage={canManage} /></details>)}{loaded && canManage && <PathRuleForm path={path} canManage={canManage} />}</section>;
}
export function AccessSource({ source }: { source: string }) {
  const t = useTranslations("directory");
  if (source.startsWith("team/")) return t("team_source", { team: source.slice(5) });
  switch (source) {
    case "public": return t("source_public");
    case "owner": return t("source_repository_owner");
    case "site": return t("source_site");
    case "direct": return t("source_direct_grant");
    case "org/default": return t("source_org_default");
    default: return t("source_unknown");
  }
}

export function LiveRepositoryAccess({ data }: { data: RepositoryAccess }) {
  const t = useTranslations("directory"); const [add, setAdd] = useState(false); const path = `/api/repos/${data.repo.split("/").map(encodeURIComponent).join("/")}/access`;
  return <div className="grid gap-5"><section className="panel p-5" aria-label={t("effective_access")}><h2 className="section-label">{t("effective_access")}</h2><p className="mt-3 text-sm text-primary">{t("role_" + ["none", "read", "triage", "write", "maintain", "admin"][Number(data.role)])}</p><p className="mt-2 text-xs leading-6 text-muted-foreground">{t("effective_role_is_the_highest_of_owner_organization_default_team_and")}</p><ul className="mt-3 grid gap-2 text-xs">{data.sources.map(source => <li key={source} className="break-all"><AccessSource source={source} /></li>)}</ul></section>
    <section className="panel" aria-label={t("repository_collaborators")}><h2 className="panel-heading section-label">{t("collaborators")}</h2>{data.grants.map(grant => <article key={grant.login + "/" + grant.team} className="flex flex-wrap justify-between gap-3 border-t border-border p-5 text-sm"><span className="break-all">{grant.team ? t("team_source", { team: grant.team }) : grant.login}</span><span>{t("role_" + ["none", "read", "triage", "write", "maintain", "admin"][Number(grant.role)])}</span></article>)}{!data.grants.length && <p className="p-5 text-sm text-muted-foreground">{t("no_direct_grants")}</p>}</section>
    <div className="grid items-start gap-5 md:grid-cols-2"><PolicyLookup path={path} />{data.canManage && <CollaboratorForm path={path} />}{data.canManage ? <DefaultRulesForm key={JSON.stringify(data.defaults)} path={path} defaults={data.defaults} /> : <section className="panel grid gap-3 p-5 text-xs"><h2 className="section-label">{t("default_protection")}</h2>{(["requireMr", "resolveThreads", "protectTags"] as const).map(key => <p key={key}>{t("rule_" + key)} · {t(data.defaults[key] ? "yes" : "no")}</p>)}<p>{t("approvals")} · {data.defaults.approvals}</p><p>{t("rule_checks")} · {data.defaults.checks.join(" · ") || t("none")}</p></section>}</div>
    <section className="panel" aria-label={t("branch_protection_rules")}><header className="panel-heading"><h2 className="section-label">{t("ref_rules")} · {data.rules.length}</h2>{data.canManage && <Button size="sm" onClick={() => setAdd(!add)}>{t("add_rule")}</Button>}</header>{data.rules.map(rule => <details key={JSON.stringify(rule)} className="border-t border-border" open><summary className="cursor-pointer break-all p-4 text-sm font-semibold text-primary">{rule.pattern}</summary><RuleEditor path={path} initial={rule} canManage={data.canManage} /></details>)}{add && <RuleEditor path={path} initial={emptyRule} canManage={data.canManage} />}{!data.canManage && <p className="p-5 text-xs text-muted-foreground">{t("repository_admin_required")}</p>}</section>
    <PathRulesPanel path={path} canManage={data.canManage} />
  </div>;
}
