/**
 * [INPUT]: 当前语言、受控权限表单和固定 BFF 路径。
 * [OUTPUT]: CSRF 保护的写入、重复提交阻止、成功时先完成弹窗关闭等回调再通知并刷新，失败时保留草稿，写入结果不明时回读直接角色。
 * [POS]: 权限管理表单共用交互，不包含任意 RPC 或凭据输入。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { asFailure, browserWrite, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { RequestFailure } from "@/components/ui/request-failure";
import type { OrgDetail, RepositoryAccess } from "@/lib/access/contracts";
import { notify } from "@/components/ui/notify";
export const fieldClass = "w-full min-w-0 border border-border bg-background px-3 py-2 text-sm focus:border-primary focus:outline-none";
export function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="grid min-w-0 gap-2 text-xs text-muted-foreground">{label}{children}</label>; }
export function Roles({ value, onChange, allowRemove = false }: { value: string; onChange: (value: string) => void; allowRemove?: boolean }) {
  const t = useTranslations("directory");
  return <select className={fieldClass} value={value} onChange={event => onChange(event.target.value)}>{[0, 1, 2, 3, 4, 5].map(role => <option key={role} value={String(role)}>{t(role === 0 && allowRemove ? "remove_grant" : "role_" + ["none", "read", "triage", "write", "maintain", "admin"][role])}</option>)}</select>;
}
export function useAccessMutation() {
  const t = useTranslations("directory");
  const router = useRouter();
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<WriteFailure>();
  const [checked, setChecked] = useState("");
  const [readError, setReadError] = useState<WriteFailure>();
  const blocked = Boolean(error?.uncertain);
  async function check(path: string, input: Record<string, unknown>) {
    const parent = path.slice(0, path.lastIndexOf("/"));
    const roleName = (role: string) => t("role_" + (["none", "read", "triage", "write", "maintain", "admin"][Number(role)] ?? role));
    if (!/\/(members|policy|collaborators)$/.test(path)) {
      router.refresh();
      return;
    }
    try {
      const response = await fetch(parent, { cache: "no-store" });
      if (!response.ok) throw await readFailure(response);
      const { data } = await response.json();
      if (path.endsWith("/policy")) {
        setChecked(t("review_role", { role: roleName((data as OrgDetail).role) }));
      } else {
        const subject = String(input.login ?? input.team);
        const entry = path.endsWith("/members")
          ? (data as OrgDetail).members.find(member => !member.team && member.login === subject)
          : (data as RepositoryAccess).grants.find(grant => (input.team ? grant.team : grant.login) === subject);
        setChecked(t("read_current_role", { subject, role: roleName(entry?.role ?? "0") }));
      }
      router.refresh();
    } catch (cause) { setReadError(asFailure(cause)); }
  }
  async function mutate(path: string, method: "POST" | "PATCH" | "PUT", input: Record<string, unknown>, done?: (data: Record<string, unknown>) => void) {
    if (locked.current || blocked) return;
    locked.current = true; setPending(true); setError(undefined); setReadError(undefined); setChecked("");
    try {
      const data = await browserWrite<Record<string, unknown>>(path, method, input);
      done?.(data ?? {}); notify.success(t("change_saved")); router.refresh();
    } catch (cause) {
      const failure = asFailure(cause, true);
      setError(failure);
      if (failure.uncertain) await check(path, input);
    } finally { locked.current = false; setPending(false); }
  }
  return { pending, blocked, mutate, feedback: error ? <div className="grid min-w-0 gap-2">
    <RequestFailure failure={error} message={error.kind === "invalid" ? t("access_invalid") : undefined} />
    {readError && <RequestFailure failure={readError} />}
    {checked && <p role="status" className="break-all text-xs">{checked}</p>}
    {blocked && (checked
      ? <Button size="sm" variant="outline" onClick={() => { setError(undefined); setChecked(""); }}>{t("review_changes")}</Button>
      : <Button size="sm" variant="outline" onClick={() => window.location.reload()}>{t("review_access")}</Button>)}
  </div> : null };
}
export function SaveButton({ pending, disabled = false, children }: { pending: boolean; disabled?: boolean; children?: ReactNode }) {
  const t = useTranslations("directory");
  return <Button type="submit" disabled={pending || disabled}>{pending ? t("saving") : children ?? t("save_changes")}</Button>;
}
export function ConfirmRemoval({ required }: { required: boolean }) {
  const t = useTranslations("directory");
  return required ? <label className="flex gap-2 text-xs text-destructive"><input type="checkbox" required />{t("confirm_removal")}</label> : null;
}
