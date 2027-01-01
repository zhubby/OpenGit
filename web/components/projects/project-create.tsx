/**
 * [INPUT]: 当前项目范围、登录名、项目名称和说明。
 * [OUTPUT]: 指定范围锁定所有者，全部项目页允许指定所有者，新建成功后进入看板。
 * [POS]: 项目目录的创建入口，所有者权限由上游复核。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { browserWrite } from "@/lib/api/browser-write";
import { boardHref } from "@/lib/projects/model";
import { pathPart } from "@/lib/resource-routes";
import { Button } from "@/components/ui/button";
import { ProjectDialog } from "./project-dialog";

export function ProjectCreate({ owner, login }: { owner: string; login: string }) {
  const t = useTranslations("directory");
  const router = useRouter();
  const [open, setOpen] = useState(false);

  async function submit(form: FormData) {
    const name = String(form.get("name")).trim();
    if (!pathPart(name)) return t("project_name_help");
    const result = await browserWrite<{ project: { id: string } }>("/api/projects", "POST", {
      owner: owner || String(form.get("owner")).trim(), name, description: form.get("description"),
    });
    router.push(boardHref(result.project.id));
  }

  return <>
    <Button aria-haspopup="dialog" onClick={() => setOpen(true)}><Plus aria-hidden />{t("project_new")}</Button>
    {open && <ProjectDialog title={t("project_create")} action={t("project_create")} error={t("project_create_failed")}
      onClose={() => setOpen(false)} onSubmit={submit}>
      <label>{t("project_owner")}
        <input required name="owner" defaultValue={owner || login} readOnly={!!owner} maxLength={80} className="og-input read-only:text-muted-foreground" />
      </label>
      <label>{t("project_name")}<input required name="name" maxLength={80} className="og-input" /></label>
      <label>{t("description")}<textarea name="description" rows={3} className="og-input resize-y" /></label>
    </ProjectDialog>}
  </>;
}
