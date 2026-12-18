/**
 * [INPUT]: Issue fixture 与仓库、编号参数。
 * [OUTPUT]: 只包含 Issue 类型的仓库工作项查询和详情文案。
 * [POS]: Web 原型的 Issue 数据边界，接入 BFF 后由 ListItems/GetItem 响应替换。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { issues, type Issue } from "./fixtures";

const isIssue = (item: Issue) => (item.kind ?? "issue") === "issue";

export function issuesForRepo(repo: string): Issue[] {
  return issues.filter((item) => item.repo === repo && isIssue(item));
}

export function findIssue(repo: string, rawNumber: string): Issue | undefined {
  if (!/^[1-9]\d*$/.test(rawNumber)) return undefined;
  const number = Number(rawNumber);
  if (!Number.isSafeInteger(number)) return undefined;
  return issuesForRepo(repo).find((item) => item.number === number);
}

export function issueDescription(issue: Issue): { body: string; reproduction: string } {
  switch (issue.number) {
    case 42:
      return {
        body: "When the browser reconnects after a proxy timeout, the cursor can point past the last confirmed event. We should replay from the client-confirmed id and ask for a snapshot when the epoch changes.",
        reproduction: "connect → wait 45s → kill stream → reconnect",
      };
    case 41:
      return {
        body: "Large repositories need a compact directory view so readers can move through source without losing their place in the tree.",
        reproduction: "open code → expand crates → scroll through a large directory",
      };
    case 39:
      return {
        body: "Archive downloads should include a stable checksum beside the artifact so clients can verify the bytes they received.",
        reproduction: "open repository → download archive → inspect response metadata",
      };
    case 37:
      return {
        body: "Document the private certificate authority rotation sequence for operators who need to renew trust without interrupting repository access.",
        reproduction: "rotate CA → restart client → verify clone and API access",
      };
    default:
      return {
        body: issue.title,
        reproduction: "fixture reproduction steps are not available",
      };
  }
}
