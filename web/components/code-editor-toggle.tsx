/**
 * [INPUT]: 文件编辑上下文和当前语言。
 * [OUTPUT]: 按路径和分支隔离的在线编辑表单，确认提交后关闭。
 * [POS]: 代码查看器的客户端交互边界，避免服务端 Shiki 组件进入浏览器包。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Pencil } from "lucide-react";
import { CodeEditor } from "./code-editor";

export function CodeEditorToggle({ owner, repo, branch, path, initial, expected }: {
  owner: string;
  repo: string;
  branch: string;
  path: string;
  initial: string;
  expected: string;
}) {
  const t = useTranslations("repository");
  const [editing, setEditing] = useState(false);
  return <div className="border-b border-[var(--line)] px-4 py-3">
    <button type="button" className="inline-flex items-center gap-1 text-xs text-[var(--green)] hover:underline" onClick={() => setEditing(value => !value)}>
      <Pencil size={13} aria-hidden />{editing ? t("cancel_edit") : t("edit_file")}
    </button>
    {editing && <CodeEditor key={JSON.stringify([owner, repo, branch, path])} onSaved={() => setEditing(false)} owner={owner} repo={repo} branch={branch} path={path} initial={initial} expected={expected} />}
  </div>;
}
