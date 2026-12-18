/**
 * [INPUT]: Private Web BFF environment variables.
 * [OUTPUT]: Validated upstream configuration without accepting browser input.
 * [POS]: Server-only OpenGit connection boundary.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

export type OpenGitConfig = {
  target: string;
  tls: boolean;
  serverName?: string;
  caFile?: string;
  protoFile: string;
};

export function readOpenGitConfig(): OpenGitConfig | null {
  const target = process.env.OPENGIT_GRPC_TARGET?.trim();
  if (!target) return null;
  if (/\s|^https?:\/\//i.test(target)) return null;
  const tls = process.env.OPENGIT_GRPC_TLS !== "false";
  if (!tls && process.env.NODE_ENV === "production") return null;
  const serverName = process.env.OPENGIT_GRPC_SERVER_NAME?.trim() || undefined;
  const caFile = process.env.OPENGIT_GRPC_CA_FILE?.trim() || undefined;
  const protoFile = process.env.OPENGIT_PROTO_FILE?.trim() || "../proto/opengit.proto";
  return { target, tls, serverName, caFile, protoFile };
}

export function upstreamUnavailableReason(): "missing" | "not_implemented" {
  return readOpenGitConfig() ? "not_implemented" : "missing";
}
