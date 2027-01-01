/**
 * [INPUT]: 本人令牌摘要、演示状态与弹窗返回的创建或撤销结果。
 * [OUTPUT]: 双语令牌列表，显示类型、范围、到期与最近使用时间，提供创建和撤销入口。
 * [POS]: 个人设置的访问令牌面板。列表只保留摘要，不接收明文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import { Button } from "@/components/ui/button";
import type { TokenSummary } from "@/lib/account/tokens";
import { roleNames } from "@/lib/directory";
import { TokenDialog, type TokenAction } from "./token-dialog";

export function TokenManager({ initialTokens, demo }: { initialTokens: TokenSummary[]; demo: boolean }) {
  const t = useTranslations("account.tokens");
  const directory = useTranslations("directory");
  const [tokens, setTokens] = useState(initialTokens);
  const [action, setAction] = useState<TokenAction | null>(null);

  return <section className="panel" aria-labelledby="tokens-heading">
    <header className="panel-heading">
      <h2 id="tokens-heading" className="section-label">
        <KeyRound aria-hidden />{t("list")}<span className="font-mono text-muted-foreground">{tokens.length}</span>
      </h2>
      <Button className="min-h-11" aria-haspopup="dialog" onClick={() => setAction({ kind: "create" })}>
        <Plus aria-hidden />{t("new")}
      </Button>
    </header>
    {tokens.length === 0 ? <div className="grid justify-items-center gap-2 px-4 py-10 text-center sm:py-14">
      <KeyRound size={28} className="mb-2 text-primary" aria-hidden />
      <h3 className="text-lg font-semibold">{t("empty")}</h3>
      <p className="max-w-sm text-sm leading-6 text-muted-foreground">{t("emptyHelp")}</p>
    </div> : <ul className="divide-y divide-border">
      {tokens.map(token => {
        const name = token.name || t("unnamed");
        const role = roleNames[Number(token.role)];
        return <li key={token.id} className="grid min-w-0 gap-3 p-4 sm:px-5">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="grid min-w-0 gap-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <h3 className="font-semibold [overflow-wrap:anywhere]">{name}</h3>
                <span className="text-xs text-primary">{t(token.service ? "service" : "personal")}</span>
              </div>
              <code className="select-all break-all text-xs text-muted-foreground">{token.id}</code>
            </div>
            <Button variant="ghost" size="sm" className="min-h-11 text-destructive" aria-haspopup="dialog"
              onClick={() => setAction({ kind: "revoke", id: token.id, name })}>
              <Trash2 aria-hidden />{t("revoke")}
            </Button>
          </div>
          <dl className="grid min-w-0 gap-2 text-xs leading-5 sm:grid-cols-3 sm:gap-4">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <dt className="text-muted-foreground">{t("scope")}</dt>
              <dd>{token.repo ? t("repository", { id: token.repo }) : t("instance")}
                {role && token.role !== "5" && <span className="block">{t("roleLimit", { role: directory("role_" + role) })}</span>}
                {token.scopes.length > 0 && <code className="block">{token.scopes.join(", ")}</code>}
              </dd>
            </div>
            <div><dt className="text-muted-foreground">{t("expires")}</dt>
              <dd>{token.expires === "0" ? t("never") : <DisplayTime value={token.expires} />}</dd></div>
            <div><dt className="text-muted-foreground">{t("lastUsed")}</dt>
              <dd>{token.lastUsed === "0" ? t("unused") : <DisplayTime value={token.lastUsed} />}</dd></div>
          </dl>
        </li>;
      })}
    </ul>}
    {action && <TokenDialog action={action} demo={demo} onClose={() => setAction(null)}
      onCreated={summary => setTokens(rows => [summary, ...rows])}
      onRevoked={id => setTokens(rows => rows.filter(row => row.id !== id))} />}
  </section>;
}
