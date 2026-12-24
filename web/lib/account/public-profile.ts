/**
 * [INPUT]: 当前会话、公开资料 RPC 和本人置顶仓库 RPC。
 * [OUTPUT]: 严格投影后的资料和置顶仓库，保留服务端版本号。
 * [POS]: 公开个人资料页与编辑 BFF 共用的数据边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { cache } from "react";
import { openGitClient } from "@/lib/opengit/grpc";

export type PublicProfile = {
  login: string;
  display: string;
  avatarSeed: string;
  bio: string;
  status: string;
  statusExpires: string;
  website: string;
  organizations: string[];
  pinned: Array<{ id: string; owner: string; name: string; description: string; branch: string; internal: boolean; language: string; updated: string }>;
  version: string;
};

function int64(value: unknown, fallback = "0"): string {
  const text = String(value ?? fallback);
  if (!/^(?:0|[1-9]\d*)$/.test(text) || BigInt(text) > BigInt("9223372036854775807")) throw new Error("Invalid profile version.");
  return text;
}

export function projectPublicProfile(value: Record<string, unknown>): PublicProfile {
  const pinned = Array.isArray(value.pinned) ? value.pinned : [];
  return {
    login: String(value.login ?? ""), display: String(value.display ?? ""), avatarSeed: String(value.avatarSeed ?? ""),
    bio: String(value.bio ?? ""), status: String(value.status ?? ""), statusExpires: int64(value.statusExpires), website: String(value.website ?? ""),
    organizations: Array.isArray(value.organizations) ? value.organizations.map(String) : [],
    pinned: pinned.map((item) => {
      const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
      return { id: String(row.id ?? ""), owner: String(row.owner ?? ""), name: String(row.name ?? ""), description: String(row.description ?? ""), branch: String(row.branch ?? ""), internal: Boolean(row.internal), language: String(row.language ?? "Unknown"), updated: int64(row.updated) };
    }),
    version: int64(value.version, "1"),
  };
}

export const readPublicProfile = cache(async (token: string, login: string): Promise<PublicProfile> => {
  return projectPublicProfile(await openGitClient().getPublicProfile(token, { login }));
});

export function profilePatch(value: Record<string, unknown>): Record<string, unknown> | null {
  const allowed = new Set(["version", "display", "bio", "status", "statusExpires", "website"]);
  if (Object.keys(value).some(key => !allowed.has(key)) || typeof value.version !== "string") return null;
  try {
    const result: Record<string, unknown> = { version: int64(value.version) };
    for (const key of ["display", "bio", "status", "website"]) {
      if (key in value && typeof value[key] !== "string") return null;
      if (key in value) result[key] = value[key];
    }
    if ("statusExpires" in value && typeof value.statusExpires !== "string") return null;
    if ("statusExpires" in value) result.statusExpires = int64(value.statusExpires);
    return result;
  } catch { return null; }
}
