/**
 * [INPUT]: 受保护的本地套接字、导入许可、单次任务请求和临时令牌。
 * [OUTPUT]: 限时、限长的预检或目标校验结果和固定错误类别。
 * [POS]: Web 独立导入进程适配器，禁止转发上游异常详情。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { importAllowed } from "@/lib/admin/web-deployment";
import { createConnection } from "node:net";
import { JobError } from "./jobs";

function reason(code: unknown) {
  if (typeof code !== "string") return "unavailable";
  if (code.startsWith("LFS_")) return "lfs";
  switch (code) {
    case "TARGET_CONFLICT": return "target";
    case "BRANCH_REQUIRED": case "INVALID_BRANCH": return "branch";
    case "SNAPSHOT_EXPIRED": return "expired";
    case "SNAPSHOT_CHANGED": case "SOURCE_CHANGED": return "changed";
    case "SOURCE_UNAVAILABLE": case "SOURCE_URL": return "source";
    case "BUSY": return "busy";
    case "TIMEOUT": case "CANCELLED": return "interrupted";
    case "EMPTY_SOURCE": return "empty";
    case "INVALID_REFS": case "UNSUPPORTED_OBJECT_FORMAT": return "refs";
    default: return "unavailable";
  }
}
export function worker<T = unknown>(action: "health" | "preview" | "publish" | "verify" | "cancel" | "cleanup", args: Record<string, string> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    // 只有 preview 会读取来源 Git 和 LFS，包括发布时快照过期后的再次预检。
    if (action === "preview" && !importAllowed(args.instance)) return reject(new JobError("forbidden", 403));
    const path = process.env.WEB_IMPORT_SOCKET;
    if (!path) return reject(new JobError("unavailable", 503));
    const socket = createConnection({ path });
    const chunks: Buffer[] = [];
    let length = 0;
    const fail = () => { socket.destroy(); reject(new JobError("unavailable", 503)); };
    socket.setTimeout(["health", "cancel", "cleanup"].includes(action) ? 3000 : 1810000, fail);
    socket.on("error", fail);
    socket.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length > 2 * 1024 * 1024) return fail();
      chunks.push(chunk);
    });
    socket.on("end", () => {
      try {
        const response = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (response.ok === true) return resolve(response.data);
        reject(new JobError(reason(response.error), 503));
      } catch { fail(); }
    });
    socket.end(JSON.stringify({ action, ...args }) + "\n");
  });
}
