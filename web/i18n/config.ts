/**
 * [INPUT]: 浏览器语言和本人语言偏好。
 * [OUTPUT]: 首批支持语言、默认值和严格类型校验。
 * [POS]: 服务端与浏览器共用的语言契约。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const locales = ["en", "zh-CN"] as const;
export type Locale = typeof locales[number];
export type LanguagePreference = "auto" | Locale;
export function isLocale(value: unknown): value is Locale { return value === "en" || value === "zh-CN"; }
export function isLanguagePreference(value: unknown): value is LanguagePreference { return value === "auto" || isLocale(value); }
