/**
 * [INPUT]: 固定评论分页 RPC 返回的 protobuf 对象。
 * [OUTPUT]: 十进制游标、明确剩余状态与最小评论投影。
 * [POS]: Issue 评论 BFF 与客户端共用类型，私有协议字段不进入浏览器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export type IssueComment = { id: string; author: string; body: string; replyTo?: string; created?: string };
export type IssueCommentPage = { comments: IssueComment[]; next: string; more: boolean };
export function projectIssueComment(comment: Record<string, unknown>): IssueComment {
  return { id: String(comment.id ?? "0"), author: String(comment.author ?? ""), body: String(comment.body ?? ""), replyTo: String(comment.replyTo ?? "0"), created: String(comment.created ?? "0") };
}
export function projectIssueCommentPage(value: Record<string, unknown>): IssueCommentPage {
  return { comments: Array.isArray(value.comments) ? value.comments.map(projectIssueComment) : [], next: String(value.next ?? "0"), more: value.more === true };
}
