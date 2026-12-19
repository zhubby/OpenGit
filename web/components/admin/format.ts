/**
 * [INPUT]: 已校验的管理员计数、字节量和时间字符串。
 * [OUTPUT]: 不损失大整数精度的显示文本。
 * [POS]: 真实管理页面共享的纯格式化函数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export function adminCount(value: string): string {
  return BigInt(value).toLocaleString("en-US");
}

export function adminBytes(value: string): string {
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
    ? `${adminCount(value)} B`
    : `${tenths / BigInt(10)}.${tenths % BigInt(10)} ${units[unit]}`;
}

export function adminUptime(value: string): string {
  const seconds = BigInt(value);
  const days = seconds / BigInt(86400);
  const hours = seconds / BigInt(3600) % BigInt(24);
  const minutes = seconds / BigInt(60) % BigInt(60);
  return days > BigInt(0) ? `${days}d ${hours}h ${minutes}m` : `${hours}h ${minutes}m ${seconds % BigInt(60)}s`;
}

export function adminLatency(value: string): string {
  const micros = BigInt(value);
  return `${micros / BigInt(1000)}.${(micros % BigInt(1000)).toString().padStart(3, "0")} ms`;
}

export function adminEventTime(seconds: string): string {
  const milliseconds = BigInt(seconds) * BigInt(1000);
  if (milliseconds > BigInt("8640000000000000")) return `${adminCount(seconds)} Unix seconds`;
  return new Date(Number(milliseconds)).toISOString();
}
