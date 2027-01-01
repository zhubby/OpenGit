/**
 * [INPUT]: 简体中文与英语领域词典、FormatJS ICU 语法树及 Web 源码。
 * [OUTPUT]: 检查两套词典、中文议题术语、ICU 参数、源码引用的静态翻译键与界面文案。
 * [POS]: Web 构建前独立质量门禁，不读取服务配置或访问网络。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, TYPE } from "@formatjs/icu-messageformat-parser";

const base = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "messages");
const languages = ["en", "zh-CN"];
const dictionaries = new Map();
const failures = [];

function flatten(value, prefix = "", result = new Map()) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${prefix || "dictionary"} must be an object`);
  for (const [key, message] of Object.entries(value)) {
    if (!key || key.includes(".")) throw new Error(`Invalid message key ${prefix}${key}`);
    const name = prefix + key;
    if (typeof message === "string" && message.trim().length) result.set(name, message);
    else if (message && typeof message === "object" && !Array.isArray(message)) flatten(message, `${name}.`, result);
    else throw new Error(`${name} must be a nonempty message string or nested object`);
  }
  return result;
}

function signature(message, language, name) {
  const argumentsByName = new Map();
  function visit(nodes) {
    for (const node of nodes) {
      if (language === "zh-CN" && node.type === TYPE.literal && /\bIssues?\b/.test(node.value)) {
        failures.push(`${language}/${name} should use 议题 for Issue`);
      }
      if (node.type !== TYPE.literal && node.type !== TYPE.pound) {
        const type = node.type === TYPE.plural ? `${TYPE[node.type]}:${node.pluralType}` : TYPE[node.type];
        const types = argumentsByName.get(node.value) ?? new Set();
        types.add(type);
        argumentsByName.set(node.value, types);
      }
      if (node.type === TYPE.select || node.type === TYPE.plural) for (const option of Object.values(node.options)) visit(option.value);
      if (node.type === TYPE.tag) visit(node.children);
    }
  }
  visit(parse(message, { requiresOtherClause: true }));
  return JSON.stringify([...argumentsByName].map(([name, types]) => [name, [...types].sort()]).sort(([a], [b]) => a.localeCompare(b)));
}

for (const language of languages) {
  const files = (await readdir(path.join(base, language))).filter(file => file.endsWith(".json")).sort();
  const messages = new Map();
  for (const file of files) {
    try {
      const entries = flatten(JSON.parse(await readFile(path.join(base, language, file), "utf8")));
      for (const [key, message] of entries) {
        const name = `${file.slice(0, -5)}.${key}`;
        try { messages.set(name, signature(message, language, name)); }
        catch (error) { failures.push(`${language}/${name} has invalid ICU: ${error.message}`); }
      }
    } catch (error) { failures.push(`${language}/${file}: ${error.message}`); }
  }
  dictionaries.set(language, { files, messages });
}
const reference = dictionaries.get("en");
for (const language of languages.slice(1)) {
  const actual = dictionaries.get(language);
  if (JSON.stringify(actual.files) !== JSON.stringify(reference.files)) failures.push(`${language} dictionary files differ from en`);
  for (const key of new Set([...reference.messages.keys(), ...actual.messages.keys()])) {
    if (!reference.messages.has(key)) failures.push(`${language}/${key} has no English counterpart`);
    else if (!actual.messages.has(key)) failures.push(`${language}/${key} is missing`);
    else if (actual.messages.get(key) !== reference.messages.get(key)) failures.push(`${language}/${key} ICU argument names or types differ from en`);
  }
}
// 单独传入词典目录时保留纯 ICU 检查，第二个参数可以指定配套的示例源码根目录。
const source = process.argv[3] ?? (process.argv[2] ? undefined : path.dirname(base));
if (source) {
  const { checkSources } = await import("./check-i18n-source.mjs");
  failures.push(...checkSources(path.resolve(source), reference.messages));
}
if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else console.log(`Validated ${reference.messages.size} messages in ${reference.files.length} domains for ${languages.join(", ")}.`);
