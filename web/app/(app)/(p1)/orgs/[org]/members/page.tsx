/**
 * [INPUT]: 组织名称、组织成员和团队继承样例。
 * [OUTPUT]: 成员、团队和默认角色的只读管理原型。
 * [POS]: P1 组织权限页面，未知组织返回 404。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import Link from "next/link";
import { ArrowLeft, Building2 } from "lucide-react";
import { notFound } from "next/navigation";
import { MemberDirectory } from "@/components/directory/member-directory";
import { getMembers, getOrganization, getTeams } from "@/lib/directory";

export async function generateMetadata({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  return { title: `${org} members` };
}

export default async function OrganizationMembersPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const organization = getOrganization(org);
  const members = getMembers(org);
  const teams = getTeams(org);
  if (!organization || !members || !teams) notFound();
  return <>
    <Link href="/orgs" className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />All organizations</Link>
    <div className="my-5 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><Building2 size={15} aria-hidden />ORGANIZATION / {organization.name.toUpperCase()}</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">Members</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{organization.description}</p></div><span className="border border-primary px-2 py-1 text-xs text-primary">DEFAULT ROLE · {organization.defaultRole === 1 ? "READ" : "TRIAGE"}</span></div>
    <MemberDirectory members={members} teams={teams} defaultRole={organization.defaultRole} />
  </>;
}
