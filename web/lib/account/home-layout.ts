/**
 * [INPUT]: 主页布局 RPC 响应或布局编辑器提交的区块顺序。
 * [OUTPUT]: 白名单、无重复且带版本号的主页布局。
 * [POS]: P2-3 主页区块配置的 Web 数据边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
export const DEFAULT_HOME_LAYOUT = ["welcome", "pending", "recent-repositories", "my-work", "open-merge-requests", "activity", "stats"] as const;
export type HomeBlock = (typeof DEFAULT_HOME_LAYOUT)[number];
export type HomeLayout = { blocks: HomeBlock[]; version: string };

const MAX_INT64 = BigInt("9223372036854775807");

function version(value: unknown): string {
  const text = String(value ?? "");
  if (!/^(?:0|[1-9]\d*)$/.test(text) || BigInt(text) > MAX_INT64) throw new Error("Invalid home layout version.");
  return text;
}

function blocks(value: unknown): HomeBlock[] {
  if (!Array.isArray(value) || value.length !== DEFAULT_HOME_LAYOUT.length || value.some(item => typeof item !== "string")) throw new Error("Invalid home layout blocks.");
  const allowed = new Set<string>(DEFAULT_HOME_LAYOUT);
  const result = value as string[];
  if (result.some(item => !allowed.has(item)) || new Set(result).size !== result.length) throw new Error("Invalid home layout blocks.");
  return result as HomeBlock[];
}

export function projectHomeLayout(value: Record<string, unknown>): HomeLayout {
  return { blocks: blocks(value.blocks), version: version(value.version) };
}

export function homeLayoutInput(value: unknown): { blocks: HomeBlock[]; version: string } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !["blocks", "version"].includes(key)) || typeof input.version !== "string") return null;
  try { return { blocks: blocks(input.blocks), version: version(input.version) }; } catch { return null; }
}
