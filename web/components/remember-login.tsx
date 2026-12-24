/**
 * [INPUT]: 登录页的两种认证方式和用户对保持登录的选择。
 * [OUTPUT]: 两个表单共享的复选框状态，切换标签时保留本次选择。
 * [POS]: 仅在当前登录页生效，不在浏览器本地保存偏好或凭据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

const RememberContext = createContext<{ checked: boolean; setChecked: (value: boolean) => void } | null>(null);

export function RememberLoginProvider({ children }: { children: ReactNode }) {
  const [checked, setChecked] = useState(true);
  return <RememberContext.Provider value={{ checked, setChecked }}>{children}</RememberContext.Provider>;
}

export function RememberLogin({ disabled }: { disabled: boolean }) {
  const t = useTranslations("auth");
  const preference = useContext(RememberContext);
  if (!preference) throw new Error("RememberLogin requires a login form provider.");
  return <label className="flex min-h-8 items-center gap-2 text-sm text-muted-foreground">
    <input className="size-4 accent-primary" type="checkbox" name="remember" disabled={disabled}
      checked={preference.checked} onChange={event => preference.setChecked(event.target.checked)} />
    {t("remember")}
  </label>;
}
