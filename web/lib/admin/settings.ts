/**
 * [INPUT]: 管理员提交的限额、维护和存储配置或 Core 的系统配置响应。
 * [OUTPUT]: 与 SystemSettings 对应的字段、默认值、整数范围和无损版本号，读取保留历史低限频。
 * [POS]: Admin 表单、BFF 及服务端页面共用的配置边界，响应仅投影公开字段。
 * [PROTOCOL]: 更新字段时同步 Core、双语词典、测试和 AGENTS.md
 */
export const systemLimits = {
  gitTransfers: { min: 1, max: 512, initial: 16 },
  lfsTransfers: { min: 1, max: 512, initial: 32 },
  fileTransfers: { min: 1, max: 512, initial: 64 },
  archiveTransfers: { min: 1, max: 128, initial: 8 },
  totalTransfers: { min: 1, max: 1024, initial: 96 },
  transferWaitMs: { min: 0, max: 30_000, initial: 1500 },
  subscriptions: { min: 1, max: 2048, initial: 64 },
  subscriptionQueries: { min: 1, max: 16, initial: 4 },
  webSubscriptions: { min: 1, max: 2048, initial: 64 },
  webReaders: { min: 1, max: 4096, initial: 256 },
  retrySeconds: { min: 1, max: 300, initial: 15 },
  verifyIntervalSeconds: { min: 0, max: 31_536_000, initial: 0 },
  gcIntervalSeconds: { min: 0, max: 31_536_000, initial: 0 },
  refRetentionDays: { min: 1, max: 3650, initial: 30 },
  minFreeBytes: { min: 0, max: Number.MAX_SAFE_INTEGER, initial: 67_108_864 },
  requestsPerMinute: { min: 0, minEnabled: 60, max: 10_000_000, initial: 6000 },
} as const;

export type SettingKey = keyof typeof systemLimits;
export type SystemSettings = { revision: string } & Record<SettingKey, number>;
export const settingKeys = Object.keys(systemLimits) as SettingKey[];

export function defaultSystemSettings(): SystemSettings {
  const settings = { revision: "0" } as SystemSettings;
  for (const key of settingKeys) settings[key] = systemLimits[key].initial;
  return settings;
}

function readFields(input: Record<string, unknown>): SystemSettings | null {
  const { revision } = input;
  if (typeof revision !== "string" || !/^(0|[1-9]\d{0,19})$/.test(revision)
    || BigInt(revision) > BigInt("18446744073709551615")) return null;
  const result = { revision } as SystemSettings;
  for (const key of settingKeys) {
    const value = input[key];
    const { min, max } = systemLimits[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) return null;
    result[key] = value;
  }
  return result;
}

export function tooFewRequests(value: number) {
  return value > 0 && value < systemLimits.requestsPerMinute.minEnabled;
}

export function parseSystemSettings(input: Record<string, unknown>): SystemSettings | null {
  const result = readFields(input);
  return result && !tooFewRequests(result.requestsPerMinute) ? result : null;
}

export function projectSystemSettings(input: Record<string, unknown>): SystemSettings {
  // 首次保存前可能从旧的 OPENGIT_RATE_PER_MINUTE 读取到 1–59。
  const { minFreeBytes } = input;
  const result = readFields(typeof minFreeBytes === "string" && /^(0|[1-9]\d{0,15})$/.test(minFreeBytes)
    ? { ...input, minFreeBytes: Number(minFreeBytes) } : input);
  if (!result) throw new Error("Invalid system settings response.");
  return result;
}
