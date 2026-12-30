/**
 * [INPUT]: 固定评论分页 RPC 返回的 protobuf 对象。
 * [OUTPUT]: 十进制游标、明确剩余状态与最小评论投影。
 * [POS]: Issue 评论 BFF 与客户端共用类型，私有协议字段不进入浏览器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { projectIssueAttachment, type IssueAttachment } from "./attachments";
export type IssueComment = { id: string; author: string; body: string; replyTo?: string; created?: string; resolved?: boolean; attachments?: IssueAttachment[]; };
export type IssueCommentPage = { comments: IssueComment[]; next: string; more: boolean };
export function projectIssueComment(comment: Record<string, unknown>): IssueComment {
  return { id: String(comment.id ?? "0"), author: String(comment.author ?? ""), body: String(comment.body ?? ""), replyTo: String(comment.replyTo ?? "0"), created: String(comment.created ?? "0"), resolved: comment.resolved === true, attachments: Array.isArray(comment.attachments) ? comment.attachments.filter((item): item is Record<string, unknown> => !!item && typeof item === "object").map(projectIssueAttachment) : [] };
}
export function projectIssueCommentPage(value: Record<string, unknown>): IssueCommentPage {
  return { comments: Array.isArray(value.comments) ? value.comments.map(projectIssueComment) : [], next: String(value.next ?? "0"), more: value.more === true };
}

export type IssueRelation = { repo: string; number: string; relation: string; target: string; other: string; repoPath?: string; targetPath?: string; current?: boolean };
export function projectIssueRelations(value: Record<string, unknown>, currentRepo?: string, currentNumber?: string): IssueRelation[] {
  return Array.isArray(value.relations) ? value.relations.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const relation = item as Record<string, unknown>;
    const number = String(relation.number ?? "0");
    const other = String(relation.other ?? "0");
    if (!/^[1-9][0-9]*$/.test(number) || !/^[1-9][0-9]*$/.test(other)) return [];
    return { repo: String(relation.repo ?? ""), number, relation: String(relation.relation ?? ""), target: String(relation.target ?? ""), other, current: currentRepo !== undefined && currentNumber !== undefined && String(relation.repo ?? "") === currentRepo && number === currentNumber };
  }) : [];
}
