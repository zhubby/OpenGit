/**
 * [INPUT]: 当前会话、仓库身份和议题已选的里程碑。
 * [OUTPUT]: 已过滤的标签属性和可选里程碑，保留当前已关闭的里程碑。
 * [POS]: 议题列表、新建和详情的服务端候选数据，写入权限由核心复核。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { openGitClient } from "@/lib/opengit/grpc";
import { projectLabels, type IssueLabel } from "./labels";

export type IssueMetadata = {
  knownLabels: IssueLabel[];
  knownMilestones: { value: string; description?: string }[];
};

export async function issueMetadata(token: string, repo: string, current = ""): Promise<IssueMetadata> {
  const metadata = await openGitClient().listMetadata(token, { repo });
  const milestones = Array.isArray(metadata.milestones) ? metadata.milestones : [];
  return {
    knownLabels: projectLabels(metadata),
    knownMilestones: milestones.flatMap(item =>
      typeof item?.name === "string" && item.name && (!item.closed || item.name === current)
        ? [{ value: item.name, description: typeof item.description === "string" ? item.description : undefined }]
        : []),
  };
}
