/**
 * [INPUT]: 临时双语词典与实际执行的 ICU 检查脚本。
 * [OUTPUT]: 语法、缺失键、嵌套参数、参数类型和必需 other 的门禁回归。
 * [POS]: 检查工具自身的反例测试，不改项目词典或连接上游。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

function check(en: Record<string, unknown>, zh: Record<string, unknown>, extraFile = false) {
  const directory = mkdtempSync(path.join(tmpdir(), "opengit-icu-check-"));
  try {
    for (const [locale, messages] of [["en", en], ["zh-CN", zh]] as const) {
      mkdirSync(path.join(directory, locale));
      writeFileSync(path.join(directory, locale, "sample.json"), JSON.stringify(messages));
    }
    if (extraFile) writeFileSync(path.join(directory, "zh-CN", "extra.json"), '{"key":"额外"}');
    const result = spawnSync(process.execPath, [path.join(process.cwd(), "scripts", "check-i18n.mjs"), directory], { encoding: "utf8" });
    return { status: result.status, output: result.stdout + result.stderr };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test("ICU checker accepts translated text, nested keys and different plural categories", () => {
  const result = check(
    { nested: { value: "<strong>{name}</strong> has {count, plural, one {# item} other {# items}}" } },
    { nested: { value: "<strong>{name}</strong> 有 {count, plural, other {# 项}}" } },
  );
  expect(result.status, result.output).toBe(0);
});

test("ICU checker rejects missing keys, files and empty messages", () => {
  for (const result of [check({ one: "One", two: "Two" }, { one: "一" }), check({ one: "One" }, { one: "一" }, true), check({ one: "One" }, { one: "" })]) {
    expect(result.status, result.output).toBe(1);
  }
});

test("ICU checker rejects argument name and type changes through nested branches", () => {
  for (const result of [
    check({ one: "Hello {name}" }, { one: "你好 {login}" }),
    check({ one: "{count, number}" }, { one: "{count}" }),
    check({ one: "{count, plural, one {{name}} other {{name}}}" }, { one: "{count, plural, other {{login}}}" }),
    check({ one: "{count, selectordinal, one {#st} other {#th}}" }, { one: "{count, plural, other {#}}" }),
  ]) expect(result.status, result.output).toBe(1);
});

test("ICU checker rejects malformed ICU and select or plural without other", () => {
  for (const message of ["Hello {name", "{count, plural, one {one}}", "{state, select, active {yes}}", "<strong>unclosed"]) {
    const result = check({ one: "Hello" }, { one: message });
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain("invalid ICU");
  }
});
