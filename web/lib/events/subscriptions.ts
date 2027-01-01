/**
 * [INPUT]: 每次开流取得的系统限额、已授权的会话、仓库稳定 ID、代次、确认游标和上游订阅工厂。
 * [OUTPUT]: 同会话同进度的读者复用事件源，最后一个读者离开时取消上游。
 * [POS]: 只限制 Web 进程的上游订阅与下游连接总数。不同会话各自鉴权和续读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ClientReadableStream, ServiceError } from "@grpc/grpc-js";
import { systemLimits } from "../admin/settings";
import { projectPublicEvent, type PublicEvent, type UpstreamEvent } from "../events";

type Source = ClientReadableStream<Record<string, unknown>>;
type Position = { sessionId: string; repoId: string; epoch: string; after: string };
type Reader = {
  data: (event: PublicEvent, epoch: string) => void;
  end: (error?: ServiceError) => void;
};
type Subscription = Position & { source: Source; readers: Set<Reader> };

export type EventStreamLimits = { webSubscriptions: number; webReaders: number; retrySeconds: number };

export function eventStreamLimits(raw: Record<string, unknown>): EventStreamLimits {
  const value = (key: keyof EventStreamLimits) => {
    const n = raw[key];
    const { min, max } = systemLimits[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) throw new Error("Invalid event stream limits.");
    return n;
  };
  return { webSubscriptions: value("webSubscriptions"), webReaders: value("webReaders"), retrySeconds: value("retrySeconds") };
}

const subscriptions = new Set<Subscription>();

function start(position: Position, open: () => Source) {
  const source = open();
  const subscription: Subscription = { ...position, source, readers: new Set() };
  subscriptions.add(subscription);
  const finish = (error?: ServiceError) => {
    if (!subscriptions.delete(subscription)) return;
    for (const reader of subscription.readers) reader.end(error);
    subscription.readers.clear();
  };
  source.on("error", finish);
  source.on("end", finish);
  source.on("data", (raw: UpstreamEvent & { epoch?: string }) => {
    if (!subscriptions.has(subscription)) return;
    try {
      const event = projectPublicEvent(raw);
      if (event.repo !== position.repoId) throw new Error("Unexpected event repository.");
      subscription.after = event.id;
      for (const reader of subscription.readers) reader.data(event, raw.epoch ?? position.epoch);
    } catch {
      finish();
      source.cancel();
    }
  });
  return subscription;
}

export function joinSubscription(position: Position, limits: EventStreamLimits, open: () => Source, reader: Reader) {
  let selected: Subscription | undefined;
  let readers = 0;
  for (const entry of subscriptions) {
    readers += entry.readers.size;
    if (readers >= limits.webReaders) return;
    if (entry.sessionId !== position.sessionId) continue;
    // 必须与已分发的末条 ID 完全一致。落后的读者需要由 Core 独立重播缺失的事件。
    if (entry.repoId === position.repoId && entry.epoch === position.epoch && entry.after === position.after) {
      selected ??= entry;
    }
  }
  if (!selected && subscriptions.size >= limits.webSubscriptions) return;
  const entry = selected ?? start(position, open);
  entry.readers.add(reader);
  return () => {
    if (!entry.readers.delete(reader) || entry.readers.size) return;
    if (subscriptions.delete(entry)) entry.source.cancel();
  };
}
