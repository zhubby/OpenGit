/**
 * [INPUT]: 简体中文与英语领域词典及 FormatJS ICU 语法树。
 * [OUTPUT]: 文件和消息键一致、合法 ICU 与相同参数名称及类型的离线检查。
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
    if (typeof message === "string" && message.length) result.set(name, message);
    else if (message && typeof message === "object" && !Array.isArray(message)) flatten(message, `${name}.`, result);
    else throw new Error(`${name} must be a nonempty message string or nested object`);
  }
  return result;
}

function signature(message) {
  const argumentsByName = new Map();
  function visit(nodes) {
    for (const node of nodes) {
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
        try { messages.set(name, signature(message)); }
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
if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else console.log(`Validated ${reference.messages.size} messages in ${reference.files.length} domains for ${languages.join(", ")}.`);
