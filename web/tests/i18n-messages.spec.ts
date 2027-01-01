/**
 * [INPUT]: 临时双语词典、TSX 样例与实际执行的国际化检查脚本。
 * [OUTPUT]: 源码引用、硬编码文案、中文术语、语法、缺失键、嵌套参数、参数类型和必需 other 的门禁回归。
 * [POS]: 检查工具自身的反例测试，不改项目词典或连接上游。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

function check(en: Record<string, unknown>, zh: Record<string, unknown>, extraFile = false, source?: string) {
  const directory = mkdtempSync(path.join(tmpdir(), "opengit-icu-check-"));
  try {
    for (const [locale, messages] of [["en", en], ["zh-CN", zh]] as const) {
      mkdirSync(path.join(directory, locale));
      writeFileSync(path.join(directory, locale, "sample.json"), JSON.stringify(messages));
    }
    if (extraFile) writeFileSync(path.join(directory, "zh-CN", "extra.json"), '{"key":"额外"}');
    const args = [path.join(process.cwd(), "scripts", "check-i18n.mjs"), directory];
    if (source) {
      mkdirSync(path.join(directory, "components"));
      writeFileSync(path.join(directory, "components", "example.tsx"), source);
      args.push(directory);
    }
    const result = spawnSync(process.execPath, args, { encoding: "utf8" });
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

test("source checker reports translation keys missing from both dictionaries", () => {
  const result = check({ ok: "OK" }, { ok: "确定" }, false, `
    import { useTranslations } from "next-intl";
    import { getTranslations as load } from "next-intl/server";
    const t = useTranslations("sample");
    const [server] = await Promise.all([load({namespace: "sample"})]);
    t("actionFailure");
    server.rich(canReply ? "reply" : "ok");
    (await load("sample.nested"))("relation_depends_on");
  `);
  expect(result.status).toBe(1);
  for (const key of ["actionFailure", "reply", "nested.relation_depends_on"]) {
    expect(result.output).toContain("Missing translation: sample." + key);
  }
  expect(result.output).toMatch(/components\/example\.tsx:\d+:\d+/);
  expect(result.output).not.toContain("sample.ok");
});

test("source checker rejects untranslated text, controls and feedback", () => {
  const result = check({ ok: "OK" }, { ok: "确定" }, false, `
    const tabs = [{ label: "Security" }];
    window.confirm("Delete this key?");
    setError("Unable to save.");
    notify.success("saved");
    const form = <><h1>Deploy keys</h1><input placeholder="输入名称" aria-label="Key name" />
      <button title="Submit form">{pending ? "Saving" : "Save"}</button></>;
  `);
  expect(result.status).toBe(1);
  for (const text of ["Security", "Delete this key?", "Unable to save.", "saved", "Deploy keys", "输入名称", "Key name", "Submit form", "Saving", "Save"]) {
    expect(result.output).toContain("Untranslated UI text: " + text);
  }
});

test("source checker respects translation scope, user data and technical literals", () => {
  const result = check({ nested: { ok: "OK" } }, { nested: { ok: "确定" } }, false, `
    import { useTranslations as translate } from "next-intl";
    const t = translate("sample.nested");
    setError("ok");
    function unrelated(t: (x: string) => void) { t("data"); }
    const form = <button aria-label={t("ok")} title={user.name}>{t("ok")} <span>OpenGit</span></button>;
    const content = <><span>{item.body}</span><code>SHA-256 ·</code></>;
  `);
  expect(result.status, result.output).toBe(0);
});

test("the Chinese glossary applies to ICU text but preserves parameter names", () => {
  const en = { label: "{count, plural, other {Issue {Issue}}}" };
  const bad = check(en, { label: "{count, plural, other {编辑 Issue {Issue}}}" });
  expect(bad.status).toBe(1);
  expect(bad.output).toContain("zh-CN/sample.label should use 议题");
  const good = check(en, { label: "{count, plural, other {编辑议题 {Issue}}}" });
  expect(good.status, good.output).toBe(0);
});
