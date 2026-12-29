/**
 * [INPUT]: docs/cli.md 的首次激活和受邀用户填写账号邮箱的示例。
 * [OUTPUT]: 分场景的本地命令说明及账号密码入口，不接收一次性凭据。
 * [POS]: 登录前首次接入指引。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Brand } from "@/components/pixels";
import { Button } from "@/components/ui/button";

export async function generateMetadata() { return { title: (await getTranslations("auth"))("activateTitle") }; }

export default async function ActivatePage() {
  const t = await getTranslations("auth");
  return (
    <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
      <section className="panel w-full min-w-0 max-w-2xl space-y-6 p-5 sm:p-9">
        <Brand />
        <h1 className="font-pixel text-3xl font-semibold sm:text-4xl">{t("activateTitle")}</h1>
        <p className="text-sm leading-6 text-muted-foreground">
          {t("activateHelp")}
        </p>
        {[
          [t("invitation"), "og auth accept-invite bob --email bob@example.com --host git.example.com:50051 < /secure/bob.invite"],
          [t("initialize"), "og auth activate alice --email alice@example.com --host git.example.com:50051 < /secure/bootstrap"],
        ].map(([title, command]) => <div key={command}>
          <h2 className="mb-2 text-sm font-semibold">{title}</h2>
          <code className="block bg-background p-3 text-[13px] leading-6 break-words text-primary">{command}</code>
        </div>)}
        <p className="text-sm leading-6 text-muted-foreground">
          {t("cliHelp")}
        </p>
        <Button asChild><Link href="/login">{t("backLogin")}</Link></Button>
      </section>
    </main>
  );
}
