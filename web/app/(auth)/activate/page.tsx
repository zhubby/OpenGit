/**
 * [INPUT]: docs/cli.md 的首次激活和受邀登录示例。
 * [OUTPUT]: 分场景的本地命令说明及账号密码入口，不接收一次性凭据。
 * [POS]: 登录前首次接入指引。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { Brand } from "@/components/pixels";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Activate with og" };

export default function ActivatePage() {
  return (
    <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
      <section className="panel w-full min-w-0 max-w-2xl space-y-6 p-5 sm:p-9">
        <Brand />
        <h1 className="font-pixel text-3xl font-semibold sm:text-4xl">Activate with og</h1>
        <p className="text-sm leading-6 text-muted-foreground">
          Run the command for your situation in a local terminal. Replace the example host, username and file path with your own.
        </p>
        {[
          ["Joining by invitation", "og auth accept-invite bob --host git.example.com:50051 < /secure/bob.invite"],
          ["Initializing a new instance only", "og auth activate alice --host git.example.com:50051 < /secure/bootstrap"],
        ].map(([title, command]) => <div key={command}>
          <h2 className="mb-2 text-sm font-semibold">{title}</h2>
          <code className="block bg-background p-3 text-[13px] leading-6 break-words text-primary">{command}</code>
        </div>)}
        <p className="text-sm leading-6 text-muted-foreground">
          The CLI signs you in and saves your credentials locally. Keep the files private. You can also register a regular account or use password login on the Web. Token-only accounts continue to use personal tokens.
        </p>
        <Button asChild><Link href="/login">Back to login →</Link></Button>
      </section>
    </main>
  );
}
