/**
 * [INPUT]: 已鉴权仓库路径、真实历史页、SSE 字节流和页面可见性。
 * [OUTPUT]: 共享实时状态、最近 200 条去重活动与确认游标恢复，初始追赶后刷新 Issue 快照。
 * [POS]: 仓库 layout 唯一订阅，初始历史与 SSR 间隙收敛、断流恢复和容量降级轮询。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { PublicEvent } from "@/lib/events";
import { EventFrameParser, publicClientEvent } from "@/lib/events-client";

type LiveStatus = "LIVE" | "RECONNECTING" | "RESYNC REQUIRED" | "LIVE_UNAVAILABLE" | "ACCESS REVOKED" | "SESSION EXPIRED";
type RepositoryEvents = { repo: string; events: PublicEvent[]; status: LiveStatus; ready: boolean };
const EventsContext = createContext<RepositoryEvents | null>(null);
export const useRepositoryEvents = () => useContext(EventsContext);

class EventResponseError extends Error {
  constructor(readonly status: number, readonly resync = false, readonly retryAfter = 0) { super("Repository event request failed."); }
}

export function RepositoryEventsProvider({ repo, children }: { repo: string; children: ReactNode }) {
  const t = useTranslations("home");
  const [events, setEvents] = useState<PublicEvent[]>([]);
  const [status, setStatus] = useState<LiveStatus>("RESYNC REQUIRED");
  const [ready, setReady] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const currentPath = useRef(pathname);
  currentPath.current = pathname;

  useEffect(() => {
    const api = `/api/repos/${repo.split("/").map(encodeURIComponent).join("/")}`;
    const lifetime = new AbortController();
    let stream: AbortController | undefined;
    let epoch = "";
    let confirmed = "0";
    let recent: PublicEvent[] = [];
    let stopped = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let wake: ((force?: boolean) => void) | undefined;
    const active = () => !stopped && !lifetime.signal.aborted;
    const pause = (milliseconds: number, earliest = 0) => new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); timers.delete(timer); wake = undefined; resolve(); };
      const timer = setTimeout(finish, milliseconds);
      timers.add(timer);
      wake = (force = false) => { if (force || Date.now() >= earliest) finish(); };
    });
    const freshSnapshot = () => {
      epoch = "";
      confirmed = "0";
      recent = [];
      setEvents([]);
      setReady(false);
      setStatus("RESYNC REQUIRED");
    };
    const terminal = (state: LiveStatus) => {
      stopped = true;
      stream?.abort();
      recent = [];
      setEvents([]);
      setReady(true);
      setStatus(state);
      if (state === "ACCESS REVOKED") router.refresh();
      else router.replace("/login");
    };
    const refreshIssue = () => {
      if (currentPath.current.includes("/issues") && !refreshTimer) {
        refreshTimer = setTimeout(() => { refreshTimer = undefined; if (active()) router.refresh(); }, 200);
      }
    };
    const accept = (values: unknown[], live: boolean) => {
      let changed = false;
      for (const value of values) {
        const event = publicClientEvent(value);
        if (!event) throw new Error("Invalid public event.");
        if (BigInt(event.id) <= BigInt(confirmed)) continue;
        recent = [...recent, event].slice(-200);
        confirmed = event.id;
        changed = true;
      }
      if (!changed) return;
      setEvents(recent);
      if (live) refreshIssue();
    };
    const failure = async (response: Response) => {
      const body = await response.json().catch(() => ({}));
      const retryAfter = Number(response.headers.get("retry-after"));
      throw new EventResponseError(response.status, body.error?.resyncRequired === true, Number.isFinite(retryAfter) ? retryAfter * 1000 : 0);
    };
    const history = async (live: boolean) => {
      const before = confirmed;
      while (active()) {
        const query = new URLSearchParams({ limit: "200", ...(epoch ? { epoch, after: confirmed } : {}) });
        const response = await fetch(`${api}/events/history?${query}`, { cache: "no-store", signal: lifetime.signal });
        if (!response.ok) await failure(response);
        const body = await response.json();
        if (!body.meta?.epoch || !Array.isArray(body.data?.events)) throw new Error("Invalid event snapshot.");
        if (epoch && epoch !== body.meta.epoch) throw new EventResponseError(409, true);
        epoch = body.meta.epoch;
        accept(body.data.events, live);
        if (body.data.events.length < 200) break;
        await pause(0);
      }
      if (active()) {
        setReady(true);
        // SSR 读取后、订阅建立前的新事件可能已被历史确认，订阅不会再重放。
        // 完整追赶结束后仅安排一次刷新，让 Issue 正文和评论快照收敛。
        if (!live && confirmed !== before) refreshIssue();
      }
    };
    let failures = 0;
    let fallback = false;
    const subscribe = async (connected: () => void) => {
      const connection = new AbortController();
      stream = connection;
      let response: Response | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        response = await fetch(`${api}/events?${new URLSearchParams({ epoch })}`, { headers: { "Last-Event-ID": confirmed }, signal: connection.signal, cache: "no-store" });
        if (!response.ok) await failure(response);
        if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) throw new Error("Invalid live response.");
        setStatus("LIVE");
        connected();
        reader = response.body.getReader();
        const parser = new EventFrameParser();
        while (active()) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const chunk = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => { timer = setTimeout(() => { connection.abort(); reject(new Error("Event heartbeat timed out.")); }, 45_000); }),
          ]).finally(() => clearTimeout(timer));
          if (chunk.done) throw new Error("Event stream disconnected.");
          for (const frame of parser.push(chunk.value)) {
            if (frame.name === "opengit.event") {
              const event = publicClientEvent(frame.data);
              if (!event || frame.id !== event.id) throw new Error("Invalid event identity.");
              accept([event], true);
            } else if (frame.name === "resync_required") throw new EventResponseError(409, true);
            else if (frame.name === "access_revoked") throw new EventResponseError(403);
            else if (frame.name === "session_expired") throw new EventResponseError(401);
            else if (frame.name === "live_unavailable") throw new EventResponseError(429);
          }
        }
      } finally {
        connection.abort();
        if (reader) await reader.cancel().catch(() => {});
        else await response?.body?.cancel().catch(() => {});
        if (stream === connection) stream = undefined;
      }
    };
    const run = async () => {
      while (active()) {
        try {
          if (!epoch || fallback) await history(fallback);
          if (!active()) break;
          await subscribe(() => { failures = 0; fallback = false; });
        } catch (error) {
          if (!active()) break;
          if (error instanceof EventResponseError && error.status === 401) { terminal("SESSION EXPIRED"); break; }
          if (error instanceof EventResponseError && [403, 404].includes(error.status)) { terminal("ACCESS REVOKED"); break; }
          if (error instanceof EventResponseError && error.status === 409 && error.resync) { freshSnapshot(); failures = 0; fallback = false; continue; }
          failures += 1;
          fallback = error instanceof EventResponseError && error.status === 429 || failures >= 6;
          setStatus(fallback ? "LIVE_UNAVAILABLE" : "RECONNECTING");
          const delay = fallback ? Math.max(30_000, error instanceof EventResponseError ? error.retryAfter : 0) : [1_000, 2_000, 4_000, 8_000, 16_000, 30_000][Math.min(failures - 1, 5)];
          await pause(delay, Date.now() + (error instanceof EventResponseError ? error.retryAfter : 0));
        }
      }
    };
    const visible = () => { if (document.visibilityState === "visible") wake?.(); };
    document.addEventListener("visibilitychange", visible);
    void run();
    return () => {
      stopped = true;
      lifetime.abort();
      stream?.abort();
      wake?.(true);
      timers.forEach(clearTimeout);
      if (refreshTimer) clearTimeout(refreshTimer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [repo, router]);

  return <EventsContext.Provider value={{ repo, events, status, ready }}>
    <p role="status" aria-label={t("repository_live_status")} className="sr-only">{t("stream_status", {status: status.replaceAll(" ", "_")})} · OpenGit</p>
    <ol aria-hidden="true" className="sr-only">
      {events.map(event => <li key={event.id} data-event-id={event.id} />)}
    </ol>
    {status === "ACCESS REVOKED" || status === "SESSION EXPIRED" ? null : children}
  </EventsContext.Provider>;
}
