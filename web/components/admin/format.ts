/**
 * [INPUT]: 已校验的管理员计数、字节量和时间字符串。
 * [OUTPUT]: 不损失大整数精度的显示文本。
 * [POS]: 真实管理页面共享的纯格式化函数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export function adminCount(value: string, locale = "en-US"): string {
  return BigInt(value).toLocaleString(locale);
}

export function adminBytes(value: string, locale = "en-US"): string {
  const bytes = BigInt(value);
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
  let divisor = BigInt(1);
  let unit = 0;
  while (bytes >= divisor * BigInt(1024) && unit < units.length - 1) {
    divisor *= BigInt(1024);
    unit += 1;
  }
  const tenths = bytes * BigInt(10) / divisor;
  return unit === 0
    ? `${adminCount(value, locale)} B`
    : `${tenths / BigInt(10)}.${tenths % BigInt(10)} ${units[unit]}`;
}

export function adminUptime(value: string, locale = "en-US"): string {
  const seconds = BigInt(value);
  const days = seconds / BigInt(86400);
  const hours = seconds / BigInt(3600) % BigInt(24);
  const minutes = seconds / BigInt(60) % BigInt(60);
  if (locale === "zh-CN") return days > BigInt(0) ? `${days}天 ${hours}小时 ${minutes}分钟` : `${hours}小时 ${minutes}分钟 ${seconds % BigInt(60)}秒`;
  return days > BigInt(0) ? `${days}d ${hours}h ${minutes}m` : `${hours}h ${minutes}m ${seconds % BigInt(60)}s`;
}

export function adminLatency(value: string): string {
  const micros = BigInt(value);
  return `${micros / BigInt(1000)}.${(micros % BigInt(1000)).toString().padStart(3, "0")} ms`;
}

export function adminEventTime(seconds: string, locale?: string): string {
  const milliseconds = BigInt(seconds) * BigInt(1000);
  if (milliseconds > BigInt("8640000000000000")) return `${adminCount(seconds)} Unix seconds`;
  const date = new Date(Number(milliseconds));
  return locale ? `${new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC" }).format(date)} UTC` : date.toISOString();
}
