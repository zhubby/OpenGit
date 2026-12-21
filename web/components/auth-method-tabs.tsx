/**
 * [INPUT]: 密码登录与个人令牌登录的表单内容。
 * [OUTPUT]: 可访问的登录方式标签页，只展示当前选中的方式。
 * [POS]: 登录页认证方式切换器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, useState, type ReactNode } from "react";

type Method = "password" | "token";

export function AuthMethodTabs({ password, token, defaultMethod = "password", labels }: {
  password: ReactNode;
  token: ReactNode;
  defaultMethod?: Method;
  labels?: { password: string; token: string; methods: string };
}) {
  const [method, setMethod] = useState<Method>(defaultMethod);
  const id = useId();
  const selected = method;
  const panelId = (value: Method) => `${id}-${value}-panel`;
  return <div>
    <div role="tablist" aria-label={labels?.methods ?? "Login methods"} className="mb-5 grid grid-cols-2 border-b border-border">
      <button type="button" role="tab" aria-selected={selected === "password"} aria-controls={panelId("password")} tabIndex={selected === "password" ? 0 : -1}
        className="border-b-2 border-transparent px-3 py-3 text-sm text-muted-foreground hover:text-foreground aria-selected:border-primary aria-selected:text-primary"
        onClick={() => setMethod("password")}>
        {labels?.password ?? "Password"}
      </button>
      <button type="button" role="tab" aria-selected={selected === "token"} aria-controls={panelId("token")} tabIndex={selected === "token" ? 0 : -1}
        className="border-b-2 border-transparent px-3 py-3 text-sm text-muted-foreground hover:text-foreground aria-selected:border-primary aria-selected:text-primary"
        onClick={() => setMethod("token")}>
        {labels?.token ?? "Personal token"}
      </button>
    </div>
    <div id={panelId("password")} role="tabpanel" hidden={selected !== "password"}>
      {password}
    </div>
    <div id={panelId("token")} role="tabpanel" hidden={selected !== "token"}>
      {token}
    </div>
  </div>;
}
