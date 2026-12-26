/**
 * [INPUT]: 组织、成员、团队、仓库授权、分支规则、健康快照和审计演示样例。
 * [OUTPUT]: 只读目录与管理页面使用的本地类型安全查询。
 * [POS]: P1 组织权限与管理原型的数据边界，不连接 gRPC 或 BFF。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type Organization = {
  name: string;
  description: string;
  avatarSeed?: string;
  defaultRole: number;
  memberCount: number;
  repositoryCount: number;
  updated: string;
};

export type OrgMember = {
  org: string;
  login: string;
  display: string;
  role: "owner" | "member";
  teams: string[];
  status: "active" | "invited";
  lastActive: string;
};

export type Team = {
  org: string;
  name: string;
  description: string;
  members: string[];
  parents: string[];
  grants: string[];
};

export type AccessGrant = {
  repo: string;
  subject: string;
  subjectType: "person" | "team" | "owner";
  role: 1 | 2 | 3 | 4 | 5;
  source: string;
  inherited: boolean;
};

export type RefRule = {
  repo: string;
  pattern: string;
  protections: string[];
  checks: string[];
  status: "enforced" | "preview";
};

export type RepoAccess = {
  repo: string;
  owner: string;
  grants: AccessGrant[];
  rules: RefRule[];
};

export type HealthSnapshot = {
  version: string;
  ready: boolean;
  sampledAt: string;
  users: number;
  repositories: number;
  requests: number;
  errors: number;
  activeStreams: number;
  freeStorage: string;
  uptime: string;
  p95: string;
};

export type AuditEvent = {
  id: string;
  actor: string;
  action: string;
  resource: string;
  category: "identity" | "repository" | "policy" | "system";
  created: string;
  outcome: "allowed" | "denied";
};

export const organizations: Organization[] = [
  {
    name: "infra",
    description: "Operations, policy, and the long way around.",
    defaultRole: 1,
    memberCount: 4,
    repositoryCount: 1,
    updated: "12 min ago",
  },
  {
    name: "studio",
    description: "Small tools with a deliberate surface area.",
    defaultRole: 2,
    memberCount: 3,
    repositoryCount: 2,
    updated: "yesterday",
  },
];

const members: Record<string, OrgMember[]> = {
  infra: [
    { org: "infra", login: "alice", display: "Alice Chen", role: "owner", teams: ["maintainers"], status: "active", lastActive: "now" },
    { org: "infra", login: "bob", display: "Bob Reyes", role: "member", teams: ["maintainers", "on-call"], status: "active", lastActive: "8 min ago" },
    { org: "infra", login: "mika", display: "Mika Ito", role: "member", teams: ["on-call"], status: "active", lastActive: "2 hr ago" },
    { org: "infra", login: "jules", display: "Jules Martin", role: "member", teams: [], status: "invited", lastActive: "pending invite" },
  ],
  studio: [
    { org: "studio", login: "alice", display: "Alice Chen", role: "owner", teams: ["design"], status: "active", lastActive: "now" },
    { org: "studio", login: "mika", display: "Mika Ito", role: "member", teams: ["design"], status: "active", lastActive: "2 hr ago" },
    { org: "studio", login: "jules", display: "Jules Martin", role: "member", teams: [], status: "active", lastActive: "41 min ago" },
  ],
};

const teams: Record<string, Team[]> = {
  infra: [
    { org: "infra", name: "maintainers", description: "Owns operational repositories and policy changes.", members: ["alice", "bob"], parents: [], grants: ["maintain", "admin"] },
    { org: "infra", name: "on-call", description: "Responds to incidents and reviews recovery changes.", members: ["bob", "mika"], parents: [], grants: ["triage", "write"] },
  ],
  studio: [
    { org: "studio", name: "design", description: "Maintains the pixel interface and visual language.", members: ["alice", "mika"], parents: [], grants: ["write"] },
  ],
};

const access: Record<string, RepoAccess> = {
  "alice/demo": {
    repo: "alice/demo",
    owner: "alice",
    grants: [
      { repo: "alice/demo", subject: "alice", subjectType: "owner", role: 5, source: "repository owner", inherited: false },
      { repo: "alice/demo", subject: "bob", subjectType: "person", role: 3, source: "direct grant", inherited: false },
      { repo: "alice/demo", subject: "on-call", subjectType: "team", role: 2, source: "team / on-call", inherited: true },
      { repo: "alice/demo", subject: "mika", subjectType: "person", role: 1, source: "direct grant", inherited: false },
    ],
    rules: [
      { repo: "alice/demo", pattern: "refs/heads/main", protections: ["merge request required", "deny force push", "up to date"], checks: ["build / unit"], status: "enforced" },
      { repo: "alice/demo", pattern: "refs/tags/*", protections: ["deny delete", "signed tags"], checks: [], status: "enforced" },
    ],
  },
  "alice/terminal-ui": {
    repo: "alice/terminal-ui",
    owner: "alice",
    grants: [
      { repo: "alice/terminal-ui", subject: "alice", subjectType: "owner", role: 5, source: "repository owner", inherited: false },
      { repo: "alice/terminal-ui", subject: "design", subjectType: "team", role: 3, source: "team / design", inherited: true },
    ],
    rules: [
      { repo: "alice/terminal-ui", pattern: "refs/heads/trunk", protections: ["merge request required", "deny force push"], checks: ["visual / snapshot"], status: "enforced" },
    ],
  },
  "infra/opengit-docs": {
    repo: "infra/opengit-docs",
    owner: "infra",
    grants: [
      { repo: "infra/opengit-docs", subject: "infra", subjectType: "owner", role: 5, source: "organization owner", inherited: false },
      { repo: "infra/opengit-docs", subject: "maintainers", subjectType: "team", role: 4, source: "team / maintainers", inherited: true },
      { repo: "infra/opengit-docs", subject: "jules", subjectType: "person", role: 1, source: "direct grant", inherited: false },
    ],
    rules: [
      { repo: "infra/opengit-docs", pattern: "refs/heads/main", protections: ["merge request required", "code owners"], checks: ["docs / links"], status: "enforced" },
    ],
  },
};

export const healthSnapshot: HealthSnapshot = {
  version: "1.7.2",
  ready: true,
  sampledAt: "2026-12-18 17:22 UTC",
  users: 12,
  repositories: 18,
  requests: 18420,
  errors: 37,
  activeStreams: 2,
  freeStorage: "74.2 GiB",
  uptime: "14d 06h 18m",
  p95: "42 ms",
};

export const auditEvents: AuditEvent[] = [
  { id: "a-1842", actor: "alice", action: "repository.created", resource: "alice/demo", category: "repository", created: "2 min ago", outcome: "allowed" },
  { id: "a-1841", actor: "bob", action: "access.changed", resource: "alice/demo · on-call", category: "policy", created: "8 min ago", outcome: "allowed" },
  { id: "a-1840", actor: "mika", action: "session.revoked", resource: "mika · web", category: "identity", created: "41 min ago", outcome: "allowed" },
  { id: "a-1839", actor: "unknown", action: "repository.read", resource: "infra/opengit-docs", category: "repository", created: "1 hr ago", outcome: "denied" },
  { id: "a-1838", actor: "alice", action: "policy.updated", resource: "infra / default role", category: "policy", created: "2 hr ago", outcome: "allowed" },
  { id: "a-1837", actor: "system", action: "maintenance.verify", resource: "instance", category: "system", created: "3 hr ago", outcome: "allowed" },
  { id: "a-1836", actor: "jules", action: "repository.read", resource: "alice/demo", category: "repository", created: "yesterday", outcome: "allowed" },
];

export const roleNames: Record<number, string> = {
  0: "none",
  1: "read",
  2: "triage",
  3: "write",
  4: "maintain",
  5: "admin",
};

export function getOrganization(name: string): Organization | undefined {
  return organizations.find((organization) => organization.name === name);
}

export function getMembers(org: string): OrgMember[] | undefined {
  return members[org];
}

export function getTeams(org: string): Team[] | undefined {
  return teams[org];
}

export function getRepoAccess(repo: string): RepoAccess | undefined {
  return access[repo];
}
