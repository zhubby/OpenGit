/**
 * [INPUT]: 当前账号可见的仓库和本人的仓库偏好。
 * [OUTPUT]: 支持读取失败后安全刷新，本地化的星标仓库页，演示模式沿用客户端的跨页状态。
 * [POS]: 右上角账户菜单下的独立个人列表。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readProblem } from "@/lib/opengit/read-failure";
import { getTranslations } from "next-intl/server";
import { SectionTitle } from "@/components/terminal";
import { RepositoryIndex } from "@/components/repository-index";
import { readRepositoriesWithStars } from "@/lib/opengit/data-source";

export async function generateMetadata() { return { title: (await getTranslations("common"))("stars") }; }

export default async function StarsPage() {
  try {
    const t = await getTranslations("common");
    return <>
      <SectionTitle kicker={t("home")} title={t("stars")} />
      <RepositoryIndex repos={await readRepositoriesWithStars()} starsOnly />
    </>;
  } catch (error) { return readProblem(error); }
}
