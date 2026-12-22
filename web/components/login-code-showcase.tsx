/**
 * [INPUT]: 登录页的多语言代码样例和本地化展示文案。
 * [OUTPUT]: 自动循环、逐字打印并带轻量语法高亮的 OpenGit 代码工作台。
 * [POS]: 认证页左侧视觉区域，不参与账号认证和会话交换。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useEffect, useMemo, useState } from "react";
import { Braces, Circle, GitBranch, Radio, Terminal } from "lucide-react";

type Language = "typescript" | "rust" | "go" | "python" | "bash";
type TokenKind = "plain" | "keyword" | "string" | "comment" | "function" | "number" | "operator";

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
    'for event in workspace.events(repo="infra"): ',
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
const keywords = new Set([
  "as", "async", "await", "const", "else", "err", "for", "fn", "func", "if", "in", "let", "mut", "new", "return", "var", "workspace",
]);

function tokenizeLine(line: string, language: Language): Array<{ kind: TokenKind; value: string }> {
  const tokens: Array<{ kind: TokenKind; value: string }> = [];
  let index = 0;
  while (index < line.length) {
    const rest = line.slice(index);
    const commentStart = language === "bash" ? rest.startsWith("#") : rest.startsWith("//");
    if (commentStart) {
      tokens.push({ kind: "comment", value: rest });
      break;
    }
    const stringMatch = rest.match(/^("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/);
    if (stringMatch) {
      tokens.push({ kind: "string", value: stringMatch[0] });
      index += stringMatch[0].length;
      continue;
    }
    const numberMatch = rest.match(/^(\b\d+(?:\.\d+)?\b)/);
    if (numberMatch) {
      tokens.push({ kind: "number", value: numberMatch[0] });
      index += numberMatch[0].length;
      continue;
    }
    const wordMatch = rest.match(/^(\b[A-Za-z_$][\w$]*\b)/);
    if (wordMatch) {
      const word = wordMatch[0];
      const afterWord = rest.slice(word.length);
      const kind = keywords.has(word)
        ? "keyword"
        : /^\s*\(/.test(afterWord) || (language === "rust" && /^\s*::/.test(afterWord))
          ? "function"
          : "plain";
      tokens.push({ kind, value: word });
      index += word.length;
      continue;
    }
    const operatorMatch = rest.match(/^(=>|::|:=|==|!=|&&|\|\||[{}()[\].,:;=+*/?<>$-])/);
    if (operatorMatch) {
      tokens.push({ kind: "operator", value: operatorMatch[0] });
      index += operatorMatch[0].length;
      continue;
    }
    const last = tokens[tokens.length - 1];
    if (last?.kind === "plain" && /^\s$/.test(rest[0])) last.value += rest[0];
    else tokens.push({ kind: "plain", value: rest[0] });
    index += 1;
  }
  return tokens;
}

function HighlightedLine({ line, language }: { line: string; language: Language }) {
  return <>{tokenizeLine(line, language).map((token, index) => <span key={`${token.kind}-${index}`} className={`code-token code-token-${token.kind}`}>{token.value}</span>)}</>;
}

export function LoginCodeShowcase({ labels }: { labels: {
  kicker: string;
  title: string;
  description: string;
  live: string;
  language: string;
  branch: string;
  event: string;
  languageNames: Record<Language, string>;
} }) {
  const [languageIndex, setLanguageIndex] = useState(0);
  const [visibleChars, setVisibleChars] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const language = languages[languageIndex];
  const code = useMemo(() => snippets[language].join("\n"), [language]);
  const visibleCode = code.slice(0, visibleChars);
  const lines = visibleCode.split("\n");
  const complete = visibleChars >= code.length;

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    setVisibleChars(reducedMotion ? code.length : 0);
    let timer: number;
    if (reducedMotion) {
      timer = window.setTimeout(() => setLanguageIndex(current => (current + 1) % languages.length), 3600);
      return () => window.clearTimeout(timer);
    }

    let current = 0;
    const print = () => {
      current = Math.min(current + 2, code.length);
      setVisibleChars(current);
      if (current < code.length) timer = window.setTimeout(print, 22);
      else timer = window.setTimeout(() => setLanguageIndex(value => (value + 1) % languages.length), 1800);
    };
    timer = window.setTimeout(print, 120);
    return () => window.clearTimeout(timer);
  }, [code, reducedMotion]);

  return <section className="login-showcase relative flex min-h-0 flex-col overflow-hidden px-5 py-5 sm:px-8 sm:py-7 lg:px-10 lg:py-9" aria-label={labels.title}>
    <div className="pointer-events-none absolute -left-24 top-20 size-72 rounded-full bg-primary/10 blur-3xl" aria-hidden />
    <div className="pointer-events-none absolute -right-28 bottom-10 size-80 rounded-full bg-cyan-300/5 blur-3xl" aria-hidden />
    <header className="relative z-10 flex items-center gap-2 text-primary">
      <Terminal size={17} aria-hidden /><span className="font-pixel text-lg font-semibold tracking-tight">OpenGit</span><span className="text-xs text-muted-foreground">/ workspace</span>
    </header>

    <div className="relative z-10 my-auto max-w-2xl py-5 sm:py-8 lg:py-10">
      <p className="mb-3 flex items-center gap-2 text-[11px] uppercase tracking-[.2em] text-primary"><Braces size={14} aria-hidden />{labels.kicker}</p>
      <h2 className="max-w-xl font-pixel text-2xl font-semibold leading-tight tracking-tight sm:text-4xl lg:text-5xl">{labels.title}</h2>
      <p className="mt-3 max-w-lg text-sm leading-6 text-muted-foreground sm:text-base">{labels.description}</p>

      <div className="mt-6 overflow-hidden border border-border/90 bg-[#0b1210]/90 shadow-[0_0_0_1px_#93fa9710,0_24px_70px_#0008]" data-testid="login-code-showcase">
        <div className="flex items-center justify-between gap-3 border-b border-border bg-[#14201b] px-3 py-2 sm:px-4">
          <div className="flex items-center gap-2" aria-hidden><Circle size={8} fill="var(--red)" className="text-[var(--red)]" /><Circle size={8} fill="var(--amber)" className="text-[var(--amber)]" /><Circle size={8} fill="var(--green)" className="text-primary" /></div>
          <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground"><GitBranch size={13} aria-hidden /><span className="truncate">{labels.branch} · opengit.config</span></div>
          <span className="shrink-0 text-[11px] text-primary">{labels.languageNames[language]}</span>
        </div>
        <pre className="min-h-[158px] whitespace-pre-wrap break-words p-3 font-mono text-[11px] leading-5 text-[#c5d9ca] sm:min-h-[184px] sm:p-4 sm:text-xs" aria-label={`${labels.language}: ${labels.languageNames[language]}`} aria-live="polite"><code>{lines.map((line, index) => <span key={`${language}-${index}`} className="block"><span className="mr-3 inline-block w-4 select-none text-right text-[#587366]">{index + 1}</span><HighlightedLine line={line} language={language} />{index === lines.length - 1 && !complete && <span className="login-code-cursor ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-primary align-middle" aria-hidden />}</span>)}</code></pre>
        <div className="flex items-center justify-between border-t border-border bg-[#0d1713] px-3 py-2 text-[10px] text-muted-foreground sm:px-4"><span className="flex items-center gap-1.5"><Radio size={12} className="text-primary" aria-hidden />{labels.event}</span><span>UTF-8 · {language.toUpperCase()}</span></div>
      </div>
    </div>
    <footer className="relative z-10 hidden items-center gap-5 text-[11px] text-muted-foreground lg:flex"><span>OpenGit / code</span><span className="h-px w-16 bg-border" aria-hidden /><span>{labels.live}</span></footer>
  </section>;
}
