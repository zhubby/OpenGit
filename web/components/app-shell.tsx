/**
 * [INPUT]: 仓库及当前账号的星标状态。
 * [OUTPUT]: 当前语言的仓库列表和仓库概览短链接。
 * [POS]: 个人主页、个人和组织详情、仓库列表与星标仓库共用，未提供星标偏好时保留服务端计数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { repositoryHref } from "@/lib/resource-routes";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import Link from "next/link";
import { ArrowUpRight, GitBranch, Globe2, LockKeyhole, Star } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import { useDemo } from "./demo-state";

export function RepoRow({ repo }: { repo: Repo }) {
  const t = useTranslations("home");
  const { isStarred, remote } = useDemo();
  const name = repo.owner + "/" + repo.name;
  const saved = isStarred(repo);
  const color = repo.language === "Rust" ? "var(--amber)" : repo.language === "TypeScript" ? "var(--blue)" : "var(--green)";
  const Privacy = repo.visibility === "PRIVATE" ? LockKeyhole : Globe2;
  return <Link href={repositoryHref(repo.owner, repo.name)} aria-label={t("open_repository", {name})}
    className="group flex items-center justify-between gap-2 border-b border-border px-4 py-4 last:border-b-0 hover:bg-muted sm:px-5">
    <div className="min-w-0">
      <div className="flex items-center gap-2 text-[15px] font-semibold text-primary">
        <span className="break-all"><span className="font-normal text-muted-foreground">{repo.owner}/</span>{repo.name}</span>
        <Privacy size={13} className="text-muted-foreground" aria-label={t(repo.visibility === "PRIVATE" ? "private" : "public")} />
      </div>
      <p className="mt-1 text-[13px] leading-5">{repo.description}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><i className="size-2" style={{backgroundColor: color}}/>{repo.language === "Unknown" ? t("unknown_language") : repo.language}</span>
        <span className="flex items-center gap-1"><GitBranch size={13} aria-hidden />{repo.branch}</span>
        <span className="flex items-center gap-1"><Star size={13} className={saved ? "text-[var(--amber)]" : ""} fill={saved ? "currentColor" : "none"} aria-hidden />{repo.stars === null ? "—" : repo.stars + (remote ? Number(saved) - Number(repo.starred ?? false) : Number(saved))}</span>
        <span>{repo.updated ? <DisplayTime value={repo.updated} /> : t("unknown_time")}</span>
      </div>
    </div>
    <ArrowUpRight size={18} className="text-muted-foreground group-hover:text-primary" aria-hidden />
  </Link>;
}
