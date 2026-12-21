/**
 * [INPUT]: 当前语言、受控权限表单和固定 BFF 路径。
 * [OUTPUT]: CSRF 保护的写入、重复提交阻止、成功刷新及保留草稿的错误反馈。
 * [POS]: 权限管理表单共用交互，不包含任意 RPC 或凭据输入。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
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
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  async function mutate(path: string, method: "POST" | "PATCH" | "PUT", input: unknown, done?: (data: Record<string, unknown>) => void) {
    if (locked.current) return;
    locked.current = true; setPending(true); setMessage(""); setFailed(false);
    try {
      const csrfResponse = await fetch("/api/auth/csrf", { cache: "no-store" });
      const csrf = await csrfResponse.json();
      if (!csrfResponse.ok || !csrf.data?.token) throw new Error("secure_request_failed");
      const response = await fetch(path, { method, headers: { "content-type": "application/json", "x-csrf-token": csrf.data.token }, body: JSON.stringify(input) });
      const body = response.status === 204 ? {} : await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 401 ? "session_ended" : response.status === 403 || response.status === 404 ? "access_forbidden" : response.status === 409 || response.status === 412 ? "access_conflict" : response.status === 400 ? "access_invalid" : "access_unavailable");
      setMessage(t("change_saved")); done?.(body.data ?? {}); router.refresh();
    } catch (error) {
      const key = error instanceof Error && ["secure_request_failed", "session_ended", "access_forbidden", "access_conflict", "access_invalid", "access_unavailable"].includes(error.message) ? error.message : "access_unavailable";
      setFailed(true); setMessage(t(key));
    } finally { locked.current = false; setPending(false); }
  }
  return { pending, mutate, feedback: message ? <p role={failed ? "alert" : "status"} className={failed ? "text-sm text-destructive" : "text-sm text-primary"}>{message}</p> : null };
}
export function SaveButton({ pending, disabled = false, children }: { pending: boolean; disabled?: boolean; children?: ReactNode }) {
  const t = useTranslations("directory");
  return <Button type="submit" disabled={pending || disabled}>{pending ? t("saving") : children ?? t("save_changes")}</Button>;
}
export function ConfirmRemoval({ required }: { required: boolean }) {
  const t = useTranslations("directory");
  return required ? <label className="flex gap-2 text-xs text-destructive"><input type="checkbox" required />{t("confirm_removal")}</label> : null;
}
