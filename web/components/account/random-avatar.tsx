/**
 * [INPUT]: 当前账号的共享头像、随机生成请求与同源 CSRF 证明。
 * [OUTPUT]: 大图预览、随机生成操作和失败提示，成功时刷新顶栏与个人资料。
 * [POS]: 个人资料页的头像操作，只触发服务端生成，不收取图片或种子。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Shuffle } from "lucide-react";
import { Avatar } from "@/components/pixels";
import { Button } from "@/components/ui/button";
import { browserWrite } from "@/lib/api/browser-write";

export function RandomAvatar({ login }: { login: string }) {
  const t = useTranslations("account");
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => { setReady(true); }, []);

  async function generate() {
    if (pending) return;
    setPending(true);
    setFailed(false);
    try {
      const { avatarSeed } = await browserWrite<{ avatarSeed: string }>("/api/account/avatar", "POST", {});
      if (!avatarSeed) throw new Error();
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return <div className="flex flex-wrap items-center gap-4 sm:gap-6">
    <div role="img" aria-label={t("avatar")} className="w-fit shrink-0 border border-border bg-card p-1 [&_svg]:size-20 sm:[&_svg]:size-24">
      <Avatar name={login} />
    </div>
    <div className="min-w-0 flex-1 basis-44 space-y-2">
      <Button variant="outline" disabled={!ready || pending} onClick={generate}>
        <Shuffle aria-hidden />{t(pending ? "generating" : "generateAvatar")}
      </Button>
      <p className="text-xs leading-5 text-muted-foreground">{t("avatarHelp")}</p>
      {failed && <p role="alert" className="text-xs leading-5 text-destructive">{t("avatarFailure")}</p>}
    </div>
  </div>;
}
