/**
 * [INPUT]: 浏览器语言头、合法账号偏好与畸形边界值。
 * [OUTPUT]: 质量值、地区匹配、根级错误回退、默认英语和账号优先级的纯解析回归。
 * [POS]: 无真实上游依赖的首屏语言契约测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import GlobalError from "../app/global-error";
import en from "../messages/en/common.json";
import { isLanguagePreference, isLocale } from "../i18n/config";
import { resolveBrowserLocale, resolveLocale } from "../i18n/resolve";

test("negotiates supported languages by quality and stable header order", () => {
  for (const [header, locale] of [
    ["en-US,en;q=0.9", "en"], ["EN-gb", "en"], ["zh-CN", "zh-CN"],
    ["zh", "zh-CN"], ["ZH-hAnS-SG", "zh-CN"], ["zh-SG", "zh-CN"],
    ["en;q=0.2,zh-CN;q=0.9", "zh-CN"], ["zh;q=0.7,en;q=0.7", "zh-CN"],
    ["en;q=0.7,zh;q=0.7", "en"], ["zh;q=0,en;q=0.5", "en"],
    ["en;q=0,zh;q=1.000", "zh-CN"], ["zh;q=0.1,zh;q=0.9,en;q=0.5", "zh-CN"],
    ["fr-FR, zh-CN;q=0.2", "zh-CN"], ["zh-TW,zh-Hans;q=0.8,en;q=0.5", "zh-CN"],
    ["zh-CN;q=0,zh;q=1,en;q=0.5", "en"], ["zh-Hans;q=0,zh;q=1,en;q=0.5", "en"],
    ["zh;q=0,zh-CN;q=1,en;q=0.5", "zh-CN"], ["zh-Latn,en;q=0.8", "en"],
    ["zh-Abcd,en;q=0.8", "en"], ["zh-Hans-TW,en;q=0.8", "en"],
    ["zh-Hant,en-GB;q=0.6", "en"], ["zh-HK,zh-MO,zh-Hant-TW", "en"],
  ]) expect(resolveBrowserLocale(header), header).toBe(locale);
});

test("rejects malformed tags and quality values with a bounded English fallback", () => {
  for (const header of [null, "", "  ", "*", "fr-FR,ja-JP", "zh_CN", "zh--CN", "../../zh",
    "zh;q=2", "zh;q=-1", "zh;q=.8", "zh;q=1.001", "zh;q=0.1234", "zh;q=NaN",
    "zh;q=0", "zh;q=0;q=1", "zh;x=1", "zh;q=1;foo=bar", "x".repeat(9000) + ",zh"]) {
    expect(resolveBrowserLocale(header), String(header)).toBe("en");
  }
  expect(resolveBrowserLocale("zh;q=bad,zh-Hans;q=0.8,en;q=0.7")).toBe("zh-CN");
});

test("account preferences override the browser while auto stays device dependent", () => {
  expect(resolveLocale("en", "zh-CN")).toBe("en");
  expect(resolveLocale("zh-CN", "en-US")).toBe("zh-CN");
  expect(resolveLocale("auto", "zh-CN")).toBe("zh-CN");
  expect(resolveLocale("auto", "en-US")).toBe("en");
  expect(resolveLocale("auto", null)).toBe("en");
  for (const value of ["en", "zh-CN"]) expect(isLocale(value)).toBe(true);
  for (const value of ["auto", "en", "zh-CN"]) expect(isLanguagePreference(value)).toBe(true);
  for (const value of [null, undefined, {}, [], "", "zh-TW", "EN", "../en", 1]) {
    expect(isLocale(value)).toBe(false);
    expect(isLanguagePreference(value)).toBe(false);
  }
  expect(isLocale("auto")).toBe(false);
});

test("root recovery renders without a translation provider or browser", () => {
  const html = renderToStaticMarkup(createElement(GlobalError, { reset() {} }));
  expect(html).toContain('<html lang="en">');
  expect(html).toContain(en.viewFailure);
  expect(html).toContain(en.retry);
});
