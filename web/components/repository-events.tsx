/**
 * [INPUT]: 已鉴权仓库路径、真实历史页、容量重试时间、SSE 字节流和页面可见性。
 * [OUTPUT]: 共享最近 200 条去重活动和确认游标，后台释放订阅，前台补读和手动重试遵守退避期限。
 * [POS]: 仓库 layout 唯一订阅，初始历史与 SSR 间隙收敛、断流恢复、容量轮询与读取故障提示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { systemLimits } from "@/lib/admin/settings";
import { readFailure, WriteFailure } from "@/lib/api/browser-write";
import { Button } from "./ui/button";
import { useRetrySeconds } from "./ui/request-failure";
import { usePathname, useRouter } from "next/navigation";
import type { PublicEvent } from "@/lib/events";
import { EventFrameParser, publicClientEvent } from "@/lib/events-client";

type LiveStatus = "LIVE" | "PAUSED" | "POLLING" | "RECONNECTING" | "RESYNC REQUIRED" | "LIVE_UNAVAILABLE" | "ACCESS REVOKED" | "SESSION EXPIRED";
type RepositoryEvents = { repo: string; events: PublicEvent[]; status: LiveStatus; ready: boolean };
const EventsContext = createContext<RepositoryEvents | null>(null);
export const useRepositoryEvents = () => useContext(EventsContext);

export function RepositoryEventsProvider({ repo, children }: { repo: string; children: ReactNode }) {
  const t = useTranslations("repository");
  const common = useTranslations("common");
  const [retryAt, setRetryAt] = useState<number>();
  const { waiting, seconds } = useRetrySeconds(retryAt);
  const [resyncing, setResyncing] = useState(false);
  const retry = useRef<(() => void) | undefined>(undefined);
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
    let hidden = document.visibilityState !== "visible";
    let resume: (() => void) | undefined;
    let catchUp = false;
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
    retry.current = () => wake?.();
    const freshSnapshot = () => {
      epoch = "";
      confirmed = "0";
      recent = [];
      setEvents([]);
      setReady(false);
      setResyncing(true);
      setStatus("RESYNC REQUIRED");
    };
    const terminal = (state: LiveStatus) => {
      stopped = true;
      stream?.abort();
      lifetime.abort();
      if (refreshTimer) clearTimeout(refreshTimer);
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
    const history = async (live: boolean) => {
      while (active() && !hidden) {
        const query = new URLSearchParams({ limit: "200", ...(epoch ? { epoch, after: confirmed } : {}) });
        const response = await fetch(`${api}/events/history?${query}`, { cache: "no-store", signal: lifetime.signal });
        if (!response.ok) throw await readFailure(response);
        const body = await response.json();
        if (!active()) return;
        if (!body.meta?.epoch || !Array.isArray(body.data?.events)) throw new Error("Invalid event snapshot.");
        if (epoch && epoch !== body.meta.epoch) throw new WriteFailure("conflict", undefined, { status: 409, resyncRequired: true });
        epoch = body.meta.epoch;
        const after = confirmed;
        accept(body.data.events, live);
        if (body.data.events.length && after === confirmed) throw new Error("Event history did not advance.");
        if (body.data.events.length < 200) break;
        await pause(0);
      }
      if (active() && !hidden) {
        setReady(true);
        recovering = false;
        // SSR 读取后、订阅建立前的新事件可能已被历史确认，订阅不会再重放。
        // 完整追赶结束后仅安排一次刷新，让 Issue 正文和评论快照收敛。
        if (!live && confirmed !== "0") refreshIssue();
      }
    };
    let failures = 0;
    let recovering = true;
    let fallback = false;
    const subscribe = async (connected: () => void) => {
      const connection = new AbortController();
      stream = connection;
      let response: Response | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        response = await fetch(`${api}/events?${new URLSearchParams({ epoch })}`, { headers: { "Last-Event-ID": confirmed }, signal: connection.signal, cache: "no-store" });
        if (!response.ok) {
          const failure = await readFailure(response);
          if (failure.status === 429 && response.headers.get("x-opengit-stream-limit") === "capacity") {
            throw new WriteFailure("unavailable", "STREAM_CAPACITY", failure);
          }
          throw failure;
        }
        if (!active() || connection.signal.aborted) return;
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
          if (!active() || connection.signal.aborted) return;
          if (chunk.done) throw new Error("Event stream disconnected.");
          for (const frame of parser.push(chunk.value)) {
            if (frame.name === "opengit.event") {
              const event = publicClientEvent(frame.data);
              if (!event || frame.id !== event.id) throw new Error("Invalid event identity.");
              accept([event], true);
            } else if (frame.name === "resync_required") throw new WriteFailure("conflict", undefined, { status: 409, resyncRequired: true });
            else if (frame.name === "access_revoked") throw new WriteFailure("forbidden", undefined, { status: 403 });
            else if (frame.name === "session_expired") throw new WriteFailure("forbidden", undefined, { status: 401 });
            else if (frame.name === "live_unavailable") {
              const data = frame.data as { reason?: string; retrySeconds?: number } | undefined;
              const capacity = data?.reason === "capacity";
              const seconds = data?.retrySeconds;
              const { min, max, initial } = systemLimits.retrySeconds;
              const wait = typeof seconds === "number" && Number.isInteger(seconds) && seconds >= min && seconds <= max ? seconds : initial;
              throw new WriteFailure("unavailable", capacity ? "STREAM_CAPACITY" : undefined, {
                status: 429, retryable: true, retryAt: capacity ? Date.now() + wait * 1000 : undefined,
              });
            }
          }
        }
      } catch (error) {
        // 切到后台的主动取消不计为断流，快速切回也由同一个循环恢复。
        if (!connection.signal.aborted || error instanceof WriteFailure || !catchUp) throw error;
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
          if (hidden) {
            setStatus("PAUSED");
            await new Promise<void>(resolve => { resume = resolve; });
            continue;
          }
          if (!epoch || fallback || recovering || catchUp) {
            catchUp = false;
            await history(!recovering);
          }
          if (!active()) break;
          if (hidden || catchUp) continue;
          await subscribe(() => { failures = 0; fallback = false; setResyncing(false); });
        } catch (error) {
          if (!active()) break;
          const failure = error instanceof WriteFailure ? error : undefined;
          if (failure?.status === 401) { terminal("SESSION EXPIRED"); break; }
          if (failure && [403, 404].includes(failure.status)) { terminal("ACCESS REVOKED"); break; }
          failures += 1;
          if (failure?.resyncRequired) {
            freshSnapshot();
            recovering = true;
            fallback = false;
            if (failures === 1 && !failure.retryAt) continue;
          } else {
            fallback = failure?.status === 429 || failures >= 6;
            setStatus(failure?.code === "STREAM_CAPACITY" ? "POLLING" : fallback ? "LIVE_UNAVAILABLE" : "RECONNECTING");
          }
          const capacity = failure?.code === "STREAM_CAPACITY";
          const earliest = failure?.retryAt ?? (capacity ? Date.now() + systemLimits.retrySeconds.initial * 1000 : 0);
          // 名额不足时历史接口仍可用，等待到期后自动补读，错开多个标签的同时重试。
          const delay = capacity ? Math.random() * 2_000
            : fallback ? 30_000 : Math.min(30_000, 1000 * 2 ** (failures - 1));
          // 计时器、可见性变化和键盘重试都要遵守同一 Retry-After，超长等待分段计时。
          const next = (capacity ? earliest : Date.now()) + delay;
          setRetryAt(failure?.retryAt);
          while (active() && Date.now() < earliest) {
            await pause(Math.min(2_000_000_000, earliest - Date.now()), earliest);
          }
          if (!active()) break;
          setRetryAt(undefined);
          if (Date.now() < next) await pause(next - Date.now());
        }
      }
    };
    const visible = () => {
      hidden = document.visibilityState !== "visible";
      if (hidden) {
        catchUp = true;
        stream?.abort();
      } else {
        resume?.();
        resume = undefined;
        wake?.();
      }
    };
    document.addEventListener("visibilitychange", visible);
    void run();
    return () => {
      stopped = true;
      lifetime.abort();
      stream?.abort();
      retry.current = undefined;
      resume?.();
      wake?.(true);
      timers.forEach(clearTimeout);
      if (refreshTimer) clearTimeout(refreshTimer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [repo, router]);

  return <EventsContext.Provider value={{ repo, events, status, ready }}>
    {status === "POLLING" && <span role="status" className="sr-only">{t("stream_polling")}</span>}
    {(status === "RECONNECTING" || status === "LIVE_UNAVAILABLE" || (status === "RESYNC REQUIRED" && resyncing)) &&
      <div className="panel mb-4 flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
        <span role="status" className="min-w-0 flex-1 basis-48 text-[var(--amber)]">
          {t(status === "RESYNC REQUIRED" ? "stream_sync" : status === "LIVE_UNAVAILABLE" ? "stream_delayed" : "stream_reconnecting")}{" "}
          {waiting && (seconds ? common("waitSeconds", { seconds }) : t("stream_wait"))}
        </span>
        {status !== "RESYNC REQUIRED" && <Button type="button" size="sm" variant="outline" disabled={waiting} onClick={() => retry.current?.()}>{t("stream_retry")}</Button>}
      </div>}
    {status === "RESYNC REQUIRED" && !resyncing && <span role="status" className="sr-only">{t("stream_sync")}</span>}
    {status === "ACCESS REVOKED" || status === "SESSION EXPIRED" ? null : children}
  </EventsContext.Provider>;
}
