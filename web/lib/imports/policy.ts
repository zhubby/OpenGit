/**
 * [INPUT]: 活跃账号、组织成员及默认权限、目标仓库不可变 ID。
 * [OUTPUT]: 导入进程占用、可建仓主体、当前策略及待发布仓库一致性检查。
 * [POS]: 建仓、续传与协作历史写入前的授权边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { entries } from "@/lib/access/contracts";
import type { Access } from "./access";
import { JobError, type Job } from "./jobs";
import { worker } from "./worker";

export async function workerActivity(client: Access["client"]) {
  if (!process.env.WEB_IMPORT_SOCKET) return null;
  try {
    const [caps, info] = await Promise.all([client.health(), worker<{ ready: boolean; active?: string[] }>("health")]);
    if (caps.repositoryImport !== true || caps.importEmptyGuard !== true || !info.ready) return null;
    return info.active ?? []; // 兼容只报告 ready 的旧导入进程。
  } catch { return null; }
}

export async function supported({ client }: Access) {
  return (await workerActivity(client)) !== null;
}

async function owns({ client, session }: Access, name: string) {
  if (name === session.login) return true;
  return entries(await client.listMembers(session.token, { name }), "members")
    .some(m => !m.team && m.login === session.login && m.role === "owner");
}
export async function owners(access: Access) {
  const { client, session } = access;
  const result = [session.login];
  const orgs = entries(await client.listOrganizations(session.token, {}), "organizations");
  for (let index = 0; index < orgs.length; index += 4) {
    const names = orgs.slice(index, index + 4).map(org => String(org.name));
    const eligible = await Promise.all(names.map(name => owns(access, name).catch(() => false)));
    result.push(...names.filter((_, i) => eligible[i]));
  }
  return result;
}

export async function policy(access: Access, owner: string) {
  if (owner === access.session.login) return "0";
  if (!await owns(access, owner)) throw new JobError("forbidden", 403);
  const result = await access.client.getOrgPolicy(access.session.token, { name: owner });
  if (!/^[0-5]$/.test(String(result.role))) throw new JobError("forbidden", 403);
  return String(result.role);
}
export async function target(access: Access, job: Job) {
  const row = await access.client.getRepository(access.session.token, { repo: job.repoId });
  if (row.id !== job.repoId || row.owner !== job.owner || row.name !== job.name || row.branch !== job.snapshot?.branch ||
    row.version !== job.repoVersion || row.deleted !== "0" || row.internal || row.archived || row.transferTo) throw new JobError("target");
}
