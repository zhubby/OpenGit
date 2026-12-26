/**
 * [INPUT]: 仓库维护者可见的 LFS 对象数量、字节数和仓库配额。
 * [OUTPUT]: 仓库设置中的 LFS 存储用量卡片。
 * [POS]: 仓库常规设置页，字段缺失时保持向后兼容并显示零用量。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { HardDrive } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Repo } from "@/lib/fixtures";

function bytes(value: string | undefined): string {
  let n: bigint;
  try { n = BigInt(value ?? "0"); } catch { n = BigInt(0); }
  if (n < BigInt(1024)) return `${n} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let unit = -1;
  while (n >= BigInt(1024) && unit < units.length - 1) { n /= BigInt(1024); unit++; }
  return `${n} ${units[unit]}`;
}

export function LfsUsage({ repository }: { repository: Repo }) {
  const t = useTranslations("repository");
  const quota = bytes(repository.quota);
  return <section className="panel" aria-labelledby="lfs-usage-heading">
    <header className="panel-heading min-h-16">
      <h2 id="lfs-usage-heading" className="flex items-center gap-2 font-semibold"><HardDrive size={16} className="text-primary" aria-hidden />{t("lfs_usage")}</h2>
    </header>
    <div className="grid gap-3 p-5 text-sm sm:grid-cols-3">
      <div><p className="text-xs text-muted-foreground">{t("lfs_objects")}</p><p className="mt-1 font-semibold">{repository.lfsObjects ?? "0"}</p></div>
      <div><p className="text-xs text-muted-foreground">{t("lfs_storage")}</p><p className="mt-1 font-semibold">{bytes(repository.lfsBytes)}</p></div>
      <div><p className="text-xs text-muted-foreground">{t("lfs_quota")}</p><p className="mt-1 font-semibold">{quota}</p></div>
    </div>
  </section>;
}
