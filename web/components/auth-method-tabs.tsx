/**
 * [INPUT]: 密码登录与个人令牌登录的表单内容。
 * [OUTPUT]: 支持方向键、Home 和 End 切换并移动焦点的登录标签页，保留两种方式的输入。
 * [POS]: 登录页认证方式切换器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, useState, type ReactNode } from "react";
import styles from "./react-bits/animated-content.module.css";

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
    <div role="tablist" aria-label={labels?.methods ?? "Login methods"} onKeyDown={(event) => {
      const { key, currentTarget } = event;
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
      event.preventDefault();
      const next = key === "Home" ? "password" : key === "End" ? "token" : method === "password" ? "token" : "password";
      setMethod(next);
      currentTarget.querySelectorAll("button")[next === "password" ? 0 : 1].focus();
    }} className={`${styles.methods} mb-5 grid grid-cols-2 border-b border-border`}>
      <button type="button" role="tab" aria-selected={selected === "password"} id={`${id}-password`} aria-controls={panelId("password")} tabIndex={selected === "password" ? 0 : -1}
        className="border-b-2 border-transparent px-3 py-3 text-sm text-muted-foreground hover:text-foreground aria-selected:border-primary aria-selected:text-primary"
        onClick={() => setMethod("password")}>
        {labels?.password ?? "Password"}
      </button>
      <button type="button" role="tab" aria-selected={selected === "token"} id={`${id}-token`} aria-controls={panelId("token")} tabIndex={selected === "token" ? 0 : -1}
        className="border-b-2 border-transparent px-3 py-3 text-sm text-muted-foreground hover:text-foreground aria-selected:border-primary aria-selected:text-primary"
        onClick={() => setMethod("token")}>
        {labels?.token ?? "Personal token"}
      </button>
    </div>
    <div id={panelId("password")} aria-labelledby={`${id}-password`} className={styles.panel} role="tabpanel" hidden={selected !== "password"}>
      {password}
    </div>
    <div id={panelId("token")} aria-labelledby={`${id}-token`} className={styles.panel} role="tabpanel" hidden={selected !== "token"}>
      {token}
    </div>
  </div>;
}
