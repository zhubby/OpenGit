/**
 * [INPUT]: 仓库文件名或 Markdown 围栏语言、未转义的原始文本行。
 * [OUTPUT]: 按整段语法着色的 React 文本，源码保留逐行定位，未知或超限内容回退原文。
 * [POS]: 代码浏览与 README 共用的服务端 Shiki 渲染，不把语法库发送给浏览器。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { Fragment } from "react";
import { bundledLanguages, codeToTokens, type BundledLanguage, type ThemedToken } from "shiki";

// 常见文件名和与 Shiki 语言名不同的后缀。其余直接使用内置别名。
const aliases = new Map([
  ["dockerfile", "docker"], ["containerfile", "docker"], ["gnumakefile", "make"],
  ["cmakelists.txt", "cmake"], ["cargo.lock", "toml"], ["go.mod", "go"],
  [".bashrc", "bash"], [".zshrc", "zsh"], [".env", "dotenv"],
  ["mjs", "js"], ["cjs", "js"], ["mts", "ts"], ["cts", "ts"],
  ["h", "c"], ["cc", "cpp"], ["hxx", "cpp"], ["hpp", "cpp"], ["cxx", "cpp"],
  ["m", "objc"], ["pl", "perl"], ["kts", "kotlin"], ["svg", "xml"],
  ["csproj", "xml"], ["c#", "csharp"], ["htm", "html"],
]);

export function fileLanguage(name: string) {
  const file = name.toLowerCase();
  if (file.startsWith("dockerfile.")) return "docker";
  return aliases.get(file) ?? file.slice(file.lastIndexOf(".") + 1);
}

async function highlight(lines: string[], language: string) {
  const lang = aliases.get(language) ?? language;
  if (!Object.hasOwn(bundledLanguages, lang) || lines.length > 5000) return;
  const source = lines.join("\n");
  if (source.length > 128 * 1024 || source.includes("\0")) return;
  try {
    // 整段分词保留跨行注释和字符串的状态。长行或高密度文件限制服务端开销。
    const { tokens } = await codeToTokens(source, {
      lang: lang as BundledLanguage, theme: "github-dark-default", tokenizeMaxLineLength: 4096, tokenizeTimeLimit: 100,
      colorReplacements: {
        "#f0f6fc": "var(--text)", "#9198a1": "var(--muted)", "#ff7b72": "var(--red)",
        "#79c0ff": "var(--blue)", "#d2a8ff": "var(--retro-purple)", "#a5d6ff": "var(--green)",
      },
    });
    if (tokens.length === lines.length && tokens.reduce((sum, row) => sum + row.length, 0) <= 30000) return tokens;
  } catch {
    // 语法加载或分词失败时依然可以阅读、选择和复制源码。
  }
}

function coloredText(line: string, tokens?: ThemedToken[]) {
  if (!tokens || tokens.map(token => token.content).join("") !== line) return line;
  return tokens.map(({ content, color, offset }) => color && color !== "var(--text)"
    ? <span key={offset} style={{ color }}>{content}</span>
    : content);
}

export async function HighlightedCode({ lines, language, numbered = false }: {
  lines: string[];
  language: string;
  numbered?: boolean;
}) {
  const tokens = await highlight(lines, language.toLowerCase());
  if (!numbered && !tokens) return lines.join("\n");
  return lines.map((line, index) => {
    const text = coloredText(line, tokens?.[index]);
    return (
      <Fragment key={index}>
        {index > 0 && "\n"}
        {numbered ? <span id={`L${index + 1}`} className="scroll-mt-6 target:bg-[var(--panel-2)]">{text}</span> : text}
      </Fragment>
    );
  });
}
