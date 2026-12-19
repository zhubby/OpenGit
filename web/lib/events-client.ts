/**
 * [INPUT]: 浏览器接收的 UTF-8 SSE 字节块和事件 JSON。
 * [OUTPUT]: 完整控制帧或经过字段与 int64 校验的公开事件。
 * [POS]: 共享客户端解析边界，保留跨块文本，不读取上游凭据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { MAX_EVENT_ID, type PublicEvent } from "./events";

export type EventFrame = { name: string; id?: string; data?: unknown };

export function publicClientEvent(value: unknown): PublicEvent | null {
  if (!value || typeof value !== "object") return null;
  const event = value as Record<string, unknown>;
  const fields = ["id", "repo", "actor", "action", "number", "created"] as const;
  if (fields.some(field => typeof event[field] !== "string")) return null;
  for (const field of ["id", "number", "created"] as const) {
    if (!/^(0|[1-9]\d*)$/.test(event[field] as string) || (event[field] as string).length > 19 || BigInt(event[field] as string) > MAX_EVENT_ID) return null;
  }
  return Object.fromEntries(fields.map(field => [field, event[field]])) as PublicEvent;
}

export class EventFrameParser {
  private pending = "";
  private decoder = new TextDecoder();

  push(bytes: Uint8Array): EventFrame[] {
    this.pending += this.decoder.decode(bytes, { stream: true });
    const frames: EventFrame[] = [];
    while (true) {
      const match = /\r?\n\r?\n/.exec(this.pending);
      if (!match || match.index === undefined) break;
      const raw = this.pending.slice(0, match.index);
      this.pending = this.pending.slice(match.index + match[0].length);
      let name = "message";
      let id: string | undefined;
      const data: string[] = [];
      for (const line of raw.split(/\r?\n/)) {
        if (!line || line.startsWith(":")) continue;
        const separator = line.indexOf(":");
        const field = separator < 0 ? line : line.slice(0, separator);
        const value = separator < 0 ? "" : line.slice(separator + 1).replace(/^ /, "");
        if (field === "event") name = value;
        if (field === "id" && !value.includes("\0")) id = value;
        if (field === "data") data.push(value);
      }
      if (data.length) frames.push({ name, ...(id ? { id } : {}), data: JSON.parse(data.join("\n")) });
    }
    if (this.pending.length > 512 * 1024) throw new Error("Event frame exceeds the client limit.");
    return frames;
  }
}
