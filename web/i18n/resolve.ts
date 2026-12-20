/**
 * [INPUT]: Accept-Language 头与已校验的账号偏好。
 * [OUTPUT]: 按质量值协商的简体中文或英语。
 * [POS]: 无网络或浏览器依赖的首屏语言解析。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { LanguagePreference, Locale } from "./config";
function match(tag: string): Locale | null {
  const parts = tag.toLowerCase().split("-");
  if (parts[0] === "en") return "en";
  if (parts[0] !== "zh" || parts.some(part => ["hant", "tw", "hk", "mo"].includes(part))) return null;
  const script = parts.find(part => /^[a-z]{4}$/.test(part));
  if (script && script !== "hans") return null;
  return "zh-CN";
}
export function resolveBrowserLocale(value: string | null): Locale {
  const ranges = (value ?? "").slice(0, 8192).split(",").flatMap((range, index) => {
    const [tag, ...parameters] = range.trim().split(";").map(part => part.trim());
    if (!/^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*$/.test(tag)) return [];
    let quality = 1;
    if (parameters.length) {
      if (parameters.length !== 1 || !/^q=(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/i.test(parameters[0])) return [];
      quality = Number(parameters[0].slice(2));
    }
    return [{ tag, quality, index, locale: match(tag), specificity: tag.split("-").length }];
  });
  ranges.sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const range of ranges) {
    if (!range.locale || range.quality === 0) continue;
    // 更具体的明确排除不能被宽泛范围重新接纳，同级重复条目取最高质量值。
    const excluded = ranges.some(denied => denied.locale === range.locale && denied.quality === 0
      && denied.specificity > range.specificity);
    if (!excluded) return range.locale;
  }
  return "en";
}
export function resolveLocale(preference: LanguagePreference, acceptLanguage: string | null): Locale {
  return preference === "auto" ? resolveBrowserLocale(acceptLanguage) : preference;
}
