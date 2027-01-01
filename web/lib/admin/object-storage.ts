/**
 * [INPUT]: 管理员提交的 S3 目标及只写凭据，或 Core 的设置快照。
 * [OUTPUT]: 开关与版本、严格校验的目标、脱敏状态和远端附件数。
 * [POS]: 表单和 BFF 共用的协议边界。Core 另校验出站目标、凭据复用条件与旧附件归属。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export type StorageTarget = {
  endpoint: string; bucket: string; region: string; prefix: string; pathStyle: boolean;
};
export type ObjectStorageSettings = StorageTarget & {
  revision: string; enabled: boolean; hasCredentials: boolean; remoteAttachments: string;
};

export const localStorageDefaults: ObjectStorageSettings = {
  revision: "0", enabled: false, endpoint: "", bucket: "", region: "us-east-1", prefix: "",
  pathStyle: true, hasCredentials: false, remoteAttachments: "0",
};

export const objectStorageFields = [
  "revision", "enabled", "endpoint", "bucket", "region", "prefix", "pathStyle", "accessKeyId", "secretAccessKey",
] as const;

function counter(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= BigInt("18446744073709551615");
}

function dnsName(host: string) {
  return host.length <= 253 && host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function ipv4(host: string) {
  const parts = host.split(".");
  return parts.length === 4 && parts.every(v => /^(?:0|[1-9]\d{0,2})$/.test(v) && Number(v) <= 255);
}

function target(input: Record<string, unknown>, empty = false): StorageTarget | null {
  const { endpoint, bucket, region, prefix, pathStyle } = input;
  if (typeof endpoint !== "string" || typeof bucket !== "string" || typeof region !== "string" ||
    typeof prefix !== "string" || typeof pathStyle !== "boolean") return null;
  if (empty && !endpoint && !bucket && !prefix && (!region || region === "us-east-1")) {
    return { endpoint, bucket, region: region || "us-east-1", prefix, pathStyle };
  }
  if (endpoint.length > 512 || !/^https?:\/\/[a-z0-9.:[\]-]+\/?$/i.test(endpoint) || /:\/?$/.test(endpoint) ||
    !/^[a-zA-Z0-9-]{1,64}$/.test(region) || bucket.length < 3 || bucket.length > 63 ||
    ipv4(bucket) || !dnsName(bucket) ||
    prefix.length > 512 || (prefix && prefix.split("/").some(part => !/^[a-zA-Z0-9._-]+$/.test(part) || part === "." || part === ".."))) return null;
  try {
    const url = new URL(endpoint);
    const literal = url.hostname.startsWith("[") || ipv4(url.hostname);
    if (!url.hostname || url.port === "0" || (literal ? !pathStyle : !dnsName(pathStyle ? url.hostname : bucket + "." + url.hostname))) return null;
    return { endpoint: url.origin, bucket, region, prefix, pathStyle };
  } catch { return null; }
}

export function projectObjectStorage(input: Record<string, unknown>): ObjectStorageSettings {
  const { revision, enabled, hasCredentials, remoteAttachments } = input;
  const value = target(input, !enabled && !hasCredentials && remoteAttachments === "0");
  if (!value || !counter(revision) || !counter(remoteAttachments) || typeof enabled !== "boolean" ||
    typeof hasCredentials !== "boolean" || (!hasCredentials && (enabled || remoteAttachments !== "0"))) {
    throw new Error("Invalid object storage settings.");
  }
  return { revision, enabled, hasCredentials, remoteAttachments, ...value };
}

export function objectStoragePatch(input: Record<string, unknown>) {
  const { revision, enabled, accessKeyId = "", secretAccessKey = "" } = input;
  if (!counter(revision) || typeof enabled !== "boolean") return null;
  if (!enabled) return Object.keys(input).length === 2 ? { revision, enabled } : null;
  const value = target(input);
  if (!value || typeof accessKeyId !== "string" || typeof secretAccessKey !== "string" ||
    !!accessKeyId !== !!secretAccessKey || !/^[!-~]{0,256}$/.test(accessKeyId) || accessKeyId.includes("/") ||
    !/^[!-~]{0,1024}$/.test(secretAccessKey)) return null;
  return { revision, enabled, ...value, accessKeyId, secretAccessKey };
}

export function sameStorageTarget(a: StorageTarget, b: StorageTarget) {
  return a.endpoint === b.endpoint && a.region === b.region && a.bucket === b.bucket &&
    a.prefix === b.prefix && a.pathStyle === b.pathStyle;
}
