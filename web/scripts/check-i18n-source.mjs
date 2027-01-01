/**
 * [INPUT]: 页面、组件与共享模块的 TypeScript 源码，已校验的词典键集合。
 * [OUTPUT]: 带文件和行号的缺失静态键与硬编码界面文案。
 * [POS]: check:i18n 的源码检查，不运行组件或加载服务配置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import path from "node:path";
import ts from "typescript";

const visibleProps = new Set(["title", "label", "alt", "placeholder", "description", "aria-label", "aria-description", "aria-valuetext"]);
const feedback = new Set(["alert", "confirm", "prompt", "setError", "setMessage", "setNotice", "setFeedback", "notify.error", "notify.success"]);
// 品牌、协议字面值、单位、示例输入与语言自称。不要按目录豁免业务组件。
const literals = new Set([
  "&gt;_", "Alice", "OpenGit", "GitHub", "English", "简体中文", "@opengit", "⌘ K", "UTC", "HTTP", "TLS", "STARTTLS",
  ".tar", "oid", "refs/heads/", "UTF-8 ·", "· opengit.config", "OpenGit / code", "SHA-256 ·",
  "you@example.org", "opengit@example.org", "smtp.example.org", "ssh-ed25519 AAAA…",
  "https://", "https://ci.example.org", "https://gitlab.example.org", "https://git.example.com", "https://ci.example.org/events", "wiki.created, discussion.closed",
]);

function unwrap(node) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)
    || ts.isAsExpression(node) || ts.isNonNullExpression(node))) node = node.expression;
  return node;
}

// 枚举静态分支，条件本身与模板插值中的业务数据不是文案。
function strings(node, visible = false) {
  node = unwrap(node);
  if (!node) return [];
  if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) return [node.text];
  if (ts.isConditionalExpression(node)) return [...strings(node.whenTrue, visible), ...strings(node.whenFalse, visible)];
  if (ts.isBinaryExpression(node)) {
    if ([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken]
      .includes(node.operatorToken.kind)) return strings(node.right, visible);
    if (visible && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return [...strings(node.left, true), ...strings(node.right, true)];
  }
  if (visible && ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map(span => span.literal.text)];
  return [];
}

function translator(node, checker) {
  node = unwrap(node);
  if (!node) return;
  if (ts.isPropertyAccessExpression(node) && ["rich", "markup", "raw"].includes(node.name.text)) node = unwrap(node.expression);
  if (ts.isIdentifier(node)) {
    const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!decl) return;
    if (ts.isVariableDeclaration(decl)) node = unwrap(decl.initializer);
    else if (ts.isBindingElement(decl) && ts.isArrayBindingPattern(decl.parent)) {
      const call = unwrap(decl.parent.parent.initializer);
      if (call && ts.isCallExpression(call) && call.expression.getText() === "Promise.all") {
        node = call.arguments[0]?.elements?.[decl.parent.elements.indexOf(decl)];
      }
    }
  }
  if (!node || !ts.isCallExpression(node)) return;
  const decl = checker.getSymbolAtLocation(node.expression)?.declarations?.[0];
  if (!decl || !ts.isImportSpecifier(decl)) return;
  const specifier = decl.parent.parent.parent.moduleSpecifier;
  if (!ts.isStringLiteral(specifier) || !["next-intl", "next-intl/server"].includes(specifier.text)) return;
  const name = (decl.propertyName ?? decl.name).text;
  if (name !== "useTranslations" && name !== "getTranslations") return;
  let namespace = node.arguments[0];
  if (namespace && ts.isObjectLiteralExpression(namespace)) {
    namespace = namespace.properties.find(key => key.name?.getText() === "namespace")?.initializer;
  }
  return namespace ? strings(namespace) : [""];
}

export function checkSources(root, messages) {
  const paths = ["app", "components", "lib", "i18n"].flatMap(dir => ts.sys.readDirectory(path.join(root, dir), [".ts", ".tsx"]));
  const program = ts.createProgram(paths, { noResolve: true, noLib: true, types: [], jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest });
  const checker = program.getTypeChecker();
  const failures = [];
  const stateKeys = new Set([...messages.keys()].map(key => key.split(".").at(-1)));
  for (const source of program.getSourceFiles()) {
    const file = path.relative(root, source.fileName).split(path.sep).join("/");
    const report = (node, message) => {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      failures.push(`${file}:${line + 1}:${character + 1} ${message}`);
    };
    function visible(node, isFeedback = false) {
      if (!node) return;
      for (const text of strings(node, true)) {
        const value = text.trim();
        if (!/(?:[a-zA-Z]{2}|\p{Script=Han})/u.test(value) || literals.has(value) || /^OpenGit \d+\.\d+\.\d+$/.test(value)) continue;
        // 表单状态也会保存供 t(error) 使用的键。
        if (isFeedback && (stateKeys.has(value) || (value.endsWith("_") && [...stateKeys].some(key => key.startsWith(value))))) continue;
        report(node, "Untranslated UI text: " + value);
      }
    }
    function visit(node) {
      if (ts.isCallExpression(node)) {
        const namespaces = translator(node.expression, checker);
        if (namespaces?.length) {
          for (const key of strings(node.arguments[0])) {
            for (const namespace of namespaces) {
              const name = namespace ? namespace + "." + key : key;
              if (!messages.has(name)) report(node, "Missing translation: " + name);
            }
          }
        }
        const callee = node.expression.getText().replace(/^window\./, "");
        if (feedback.has(callee)) visible(node.arguments[0], callee.startsWith("set"));
      }
      if (ts.isJsxText(node)) visible(node);
      if (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent)) visible(node.expression);
      if (ts.isJsxAttribute(node) && node.initializer && visibleProps.has(node.name.getText())) {
        visible(ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer);
      }
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "label") visible(node.initializer);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return failures;
}
