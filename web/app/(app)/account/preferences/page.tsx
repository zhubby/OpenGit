/**
 * [INPUT]: 当前会话、实时个人资料、本人通知邮箱与演示账号。
 * [OUTPUT]: 个人信息、随机头像与通知邮箱入口，邮箱读取失败不影响其他操作。
 * [POS]: 共用应用顶栏的个人设置默认页。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowRight, UserRound } from "lucide-react";
import { currentSession } from "@/lib/auth/session";
import { readAccount } from "@/lib/admin/server";
import { webDataMode } from "@/lib/opengit/data-source";
import { projectEmailPreferences } from "@/lib/mail";
import { openGitClient } from "@/lib/opengit/grpc";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { RandomAvatar } from "@/components/account/random-avatar";
import { PublicProfileForm } from "@/components/account/public-profile-form";
import { readPublicProfile } from "@/lib/account/public-profile";
import { readRepositories } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("account"))("profile") }; }

export default async function ProfilePage() {
  const t = await getTranslations("account");
  const remote = webDataMode() === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");

  const [account, notifications, publicProfile, repositories] = session ? await Promise.all([
    readAccount(session),
    openGitClient().getEmailPreferences(session.token).then(projectEmailPreferences).catch(() => null),
    readPublicProfile(session.token, session.login),
    readRepositories(),
  ]) : [{ login: "alice", display: "Alice", admin: true }, { email: "", verified: false }, { login: "alice", display: "Alice", avatarSeed: "", bio: "", status: "", statusExpires: "0", website: "", organizations: [], pinned: [], version: "1" }, []];
  const email = notifications?.email ?? "";
  const details = [
    { label: t("username"), value: "@" + account.login },
    { label: t("displayName"), value: account.display },
    { label: t("role"), value: t(account.admin ? "administrator" : "user") },
    { label: t("email"), value: <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {email && <span className="min-w-0">{email}</span>}
      <Link href="/account/notifications" className="terminal-link inline-flex items-center gap-1">
        {!notifications ? t("emailUnavailable") : !email ? t("setEmail") : t(notifications.verified ? "verified" : "unverified")}
        <ArrowRight size={14} aria-hidden />
      </Link>
    </div> },
  ];
  return <SettingsDashboard active="profile" login={account.login} display={account.display} session={session ?? undefined} admin={account.admin}>
    <section id="profile" aria-labelledby="profile-heading" className="panel">
      <header className="panel-heading">
        <h2 id="profile-heading" className="section-label"><UserRound aria-hidden />{t("details")}</h2>
      </header>
      <div className="p-4 sm:p-5">
        <RandomAvatar login={account.login} />
        <dl className="mt-5 divide-y divide-border border-t border-border text-sm leading-5">
          {details.map(({ label, value }) => <div key={label} className="grid items-center gap-1 pt-3 not-last:pb-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
          </div>)}
        </dl>
      </div>
    </section>
    {session && <section className="panel" aria-labelledby="public-profile-heading">
      <header className="panel-heading"><h2 id="public-profile-heading" className="section-label"><UserRound aria-hidden />{t("publicProfile")}</h2></header>
      <div className="p-4 sm:p-5"><PublicProfileForm profile={publicProfile} repositories={repositories.flatMap(repo => repo.id ? [{ id: repo.id, owner: repo.owner, name: repo.name, description: repo.description }] : [])} /></div>
    </section>}
  </SettingsDashboard>;
}
