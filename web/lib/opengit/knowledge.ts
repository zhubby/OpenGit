/**
 * [INPUT]: 已解析的仓库名称、当前登录身份和有效仓库角色。
 * [OUTPUT]: 仅服务端使用的会话及可传入页面的显示权限、按仓隔离的只读样例和错误边界。
 * [POS]: 讨论区与 Wiki 首屏读取。实际写权限仍由核心服务核验。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { status } from "@grpc/grpc-js";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import type { Access, Reply, Topic, WikiEntry } from "@/lib/knowledge";
import { readRepository, webDataMode } from "./data-source";
import { OpenGitGrpcError } from "./grpc";
import { readProblem } from "./read-failure";

export async function knowledgeContext(owner: string, name: string) {
  const demo = webDataMode() === "fixtures";
  const [repository, session] = await Promise.all([readRepository(owner, name), demo ? null : currentSession()]);
  if (!demo && !session) redirect("/login");
  if (!repository) notFound();
  const access: Access = {
    demo, archived: !!repository.archived, login: session?.login ?? "", role: Number(repository.role ?? "0"),
  };
  return { repo: owner + "/" + name, session, access };
}

export function knowledgeProblem(error: unknown) {
  if (error instanceof OpenGitGrpcError && error.code === status.NOT_FOUND) notFound();
  return readProblem(error);
}

export const samplePage: WikiEntry = {
  path: "Home", title: "Home", version: "1", action: "created", sourceVersion: "0",
  author: "alice", updated: "2 hr ago",
  body: "## Getting started\n\nClone the repository and run the tests before opening a pull request.\n\n```sh\ncargo test --workspace\n```\n\nSee [open issues](/alice/demo/issues) for work in progress.",
};
export const sampleTopic: Topic = {
  id: "1", title: "How should we handle reconnects?", category: "general",
  body: "Should the client resume from the last event or reload the entire issue list?",
  author: "mika", created: "2 hr ago", updated: "18 min ago", version: "2", closed: false, answer: "0",
};
export const sampleReply: Reply = {
  id: "2", replyTo: "0", author: "alice", created: "18 min ago", updated: "18 min ago", version: "1",
  body: "Resume from the last event. We only need a fresh snapshot when the cursor expires.",
};
