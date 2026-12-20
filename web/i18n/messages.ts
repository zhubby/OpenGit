/**
 * [INPUT]: 固定支持语言与按领域拆分的本地词典。
 * [OUTPUT]: 只加载受支持语言的完整消息对象。
 * [POS]: 服务端翻译资源装配，不接受动态用户模块路径。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locale } from "./config";
export async function loadMessages(locale: Locale) {
  const directory = join(process.cwd(), "messages", locale);
  const files = (await readdir(directory)).filter(file => file.endsWith(".json"));
  return Object.fromEntries(await Promise.all(files.map(async file => [file.slice(0, -5), JSON.parse(await readFile(join(directory, file), "utf8"))])));
}
