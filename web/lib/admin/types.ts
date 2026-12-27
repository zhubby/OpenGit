/**
 * [INPUT]: 真实管理员统计、监控采样和领域审计事件。
 * [OUTPUT]: 不含凭据、内部路径或原始详情的只读管理视图契约。
 * [POS]: Admin 服务端投影、BFF 与页面共用类型，计数和游标保持十进制字符串。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

export type AdminHealth = {
  version: string;
  ready: boolean;
  database: string;
  schemaVersion: string;
  users: string;
  repositories: string;
  events: string;
  storedBytes: string;
  freeBytes: string;
  requests: string;
  errors: string;
  activeStreams: string;
  uptimeSeconds: string;
  p95LatencyMicros: string;
  sampledAt: string | null;
  compatible: boolean | null;
};

export type AdminAuditEvent = { id: string; repo: string; actor: string; action: string; number: string; created: string };
export type AdminAuditPage = { events: AdminAuditEvent[]; nextCursor: string | null; epoch: string };
export type AdminOrganizationSummary = {
  name: string;
  description: string;
  avatarSeed: string;
  owner: string;
  members: string;
  repositories: string;
  projects: string;
};
export type AdminOrganizationPage = { organizations: AdminOrganizationSummary[]; nextAfter: string | null };
export type AdminProjectSummary = {
  id: string;
  owner: string;
  name: string;
  description: string;
  closed: boolean;
  version: string;
  updated: string;
  cursor: string;
};
export type AdminProjectPage = { projects: AdminProjectSummary[]; nextAfter: string | null };
