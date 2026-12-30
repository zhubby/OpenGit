/**
 * [INPUT]: 固定 Release/Asset protobuf 响应与 附件与发布 API 的 Base64url 键。
 * [OUTPUT]: 显式浏览器投影、安全标签键和可验证附件摘要。
 * [POS]: 发布 BFF 与页面的共享边界，不暴露内部 blob ID。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Release } from "@/lib/releases";
export function releaseRouteKey(value: string): string {
  if (typeof window === "undefined") return Buffer.from(value, "utf8").toString("base64url");
  const bytes = new TextEncoder().encode(value); let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeReleaseKey(value: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,1400}$/.test(value)) return null;
  const decoded = Buffer.from(value, "base64url").toString("utf8");
  if (!decoded || /[\u0000-\u001f\u007f]/.test(decoded) || releaseRouteKey(decoded) !== value) return null;
  return decoded;
}
export type LiveRelease = Release & { key: string; draft: boolean; version: string; target: string; oid: string; published: string };
export function projectRelease(value: Record<string, unknown>, repo: string): LiveRelease {
  const tag = String(value.tag ?? "");
  return { repo, tag, key: releaseRouteKey(tag), title: String(value.name || tag), author: String(value.author ?? ""), created: String(value.created ?? "0"), prerelease: value.prerelease === true, body: String(value.body ?? ""), assets: [], draft: value.draft === true, version: String(value.version ?? "0"), target: String(value.target ?? ""), oid: String(value.oid ?? ""), published: String(value.published ?? "0") };
}
export function projectAsset(value: Record<string, unknown>) {
  return { name: String(value.name ?? ""), size: String(value.size ?? "0"), sha256: String(value.sha256 ?? ""), mediaType: "application/octet-stream" };
}
