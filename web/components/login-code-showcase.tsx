/**
 * [INPUT]: 登录页的多语言代码样例和本地化展示文案。
 * [OUTPUT]: 可切换语言、逐字打印的 OpenGit 代码工作台。
 * [POS]: 认证页左侧视觉区域，不参与账号认证和会话交换。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useEffect, useMemo, useState } from "react";
import { Braces, Circle, GitBranch, Radio, Terminal } from "lucide-react";

type Language = "typescript" | "rust" | "go" | "python" | "bash";

const snippets: Record<Language, string[]> = {
  typescript: [
    'const session = await opengit.connect({',
    '  host: "code.local",',
    '  identity: "team@opengit"',
    '});',
    '',
    'await session.repositories.watch({',
    '  visibility: "private",',
    '  onPush: deployPreview',
    '});',
  ],
  rust: [
    'let session = OpenGit::connect("code.local").await?;',
    'let repo = session.repository("infra/console").await?;',
    '',
    'repo.events()',
    '    .filter(Event::is_push)',
    '    .for_each(deploy_preview);',
  ],
  go: [
    'client, err := opengit.New("code.local")',
    'if err != nil {',
    '    return err',
    '}',
    '',
    'return client.Repositories().Watch(ctx, "infra")',
  ],
  python: [
    'workspace = opengit.connect("code.local")',
    'for event in workspace.events(repo="infra"):',
    '    if event.action == "push":',
    '        deploy_preview(event.commit)',
  ],
  bash: [
    '$ og auth login --host code.local',
    '✓ session saved to ~/.config/opengit',
    '',
    '$ og repo watch infra/console --on-push',
    '→ listening for repository events',
  ],
};

const languages: Language[] = ["typescript", "rust", "go", "python", "bash"];

export function LoginCodeShowcase({ labels }: { labels: {
  kicker: string;
  title: string;
  description: string;
  live: string;
  language: string;
  connected: string;
  branch: string;
  event: string;
  languageNames: Record<Language, string>;
} }) {
  const [language, setLanguage] = useState<Language>("typescript");
  const [visibleChars, setVisibleChars] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const code = useMemo(() => snippets[language].join("\n"), [language]);
  const visibleCode = reducedMotion ? code : code.slice(0, visibleChars);
  const lines = visibleCode.split("\n");
  const complete = reducedMotion || visibleChars >= code.length;

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    setVisibleChars(0);
    if (reducedMotion) return;
    const timer = window.setInterval(() => {
      setVisibleChars(current => {
        if (current >= code.length) {
          window.clearInterval(timer);
          return current;
        }
        return Math.min(current + 2, code.length);
      });
    }, 24);
    return () => window.clearInterval(timer);
  }, [code, reducedMotion]);

  return <section className="login-showcase relative flex min-h-[370px] flex-col overflow-hidden border-b border-border px-5 py-6 sm:min-h-[430px] sm:px-8 lg:min-h-screen lg:border-b-0 lg:border-r lg:px-10 lg:py-10" aria-label={labels.title}>
    <div className="pointer-events-none absolute -left-24 top-20 size-72 rounded-full bg-primary/10 blur-3xl" aria-hidden />
    <div className="pointer-events-none absolute -right-28 bottom-10 size-80 rounded-full bg-cyan-300/5 blur-3xl" aria-hidden />
    <header className="relative z-10 flex items-center justify-between gap-4">
      <div className="flex items-center gap-2 text-primary"><Terminal size={17} aria-hidden /><span className="font-pixel text-lg font-semibold tracking-tight">OpenGit</span><span className="text-xs text-muted-foreground">/ workspace</span></div>
      <span className="hidden items-center gap-2 text-xs text-muted-foreground sm:flex"><span className="size-1.5 animate-pulse rounded-full bg-primary" aria-hidden />{labels.connected}</span>
    </header>

    <div className="relative z-10 my-auto max-w-2xl py-8 lg:py-12">
      <p className="mb-4 flex items-center gap-2 text-xs uppercase tracking-[.22em] text-primary"><Braces size={15} aria-hidden />{labels.kicker}</p>
      <h2 className="max-w-xl font-pixel text-3xl font-semibold leading-tight tracking-tight sm:text-5xl">{labels.title}</h2>
      <p className="mt-4 max-w-lg text-sm leading-6 text-muted-foreground sm:text-base">{labels.description}</p>

      <div className="mt-8 overflow-hidden border border-border bg-[#0b1210]/90 shadow-[0_0_0_1px_#93fa9710,0_24px_70px_#0008]" data-testid="login-code-showcase">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-[#14201b] px-3 py-2.5 sm:px-4">
          <div className="flex items-center gap-2" aria-hidden><Circle size={9} fill="var(--red)" className="text-[var(--red)]" /><Circle size={9} fill="var(--amber)" className="text-[var(--amber)]" /><Circle size={9} fill="var(--green)" className="text-primary" /></div>
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground"><GitBranch size={13} aria-hidden />{labels.branch} · opengit.config</div>
          <span className="hidden text-[11px] text-primary sm:block">{labels.live}</span>
        </div>
        <div className="border-b border-border px-2 py-2 sm:px-3" role="tablist" aria-label={labels.language}>
          <div className="flex gap-1 overflow-x-auto">
            {languages.map(item => <button key={item} type="button" role="tab" aria-selected={language === item} aria-label={labels.languageNames[item]} onClick={() => setLanguage(item)} className="shrink-0 border border-transparent px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:border-border hover:text-foreground aria-selected:border-primary/60 aria-selected:bg-primary/10 aria-selected:text-primary">{labels.languageNames[item]}</button>)}
          </div>
        </div>
        <pre className="min-h-[174px] overflow-x-auto p-3 font-mono text-[11px] leading-6 text-[#c5d9ca] sm:min-h-[204px] sm:p-4 sm:text-xs" aria-live="polite"><code>{lines.map((line, index) => <span key={`${language}-${index}`} className="block"><span className="mr-4 inline-block w-4 select-none text-right text-[#587366]">{index + 1}</span><span>{line}</span>{index === lines.length - 1 && !complete && <span className="login-code-cursor ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-primary align-middle" aria-hidden />}</span>)}</code></pre>
        <div className="flex items-center justify-between border-t border-border bg-[#0d1713] px-3 py-2 text-[10px] text-muted-foreground sm:px-4"><span className="flex items-center gap-1.5"><Radio size={12} className="text-primary" aria-hidden />{labels.event}</span><span>UTF-8 · {language.toUpperCase()}</span></div>
      </div>
    </div>

    <footer className="relative z-10 hidden items-center gap-5 text-[11px] text-muted-foreground lg:flex"><span>01 / 05</span><span className="h-px w-16 bg-border" aria-hidden /><span>secure by default</span></footer>
  </section>;
}
