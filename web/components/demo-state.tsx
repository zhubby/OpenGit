/**
 * [INPUT]: 初始通知、仓库偏好、数据源模式和跨页面的单条操作。
 * [OUTPUT]: 演示状态或真实星标与通知写入、轮询及共享摘要，会话过期时移除受保护界面并保留错误标识。
 * [POS]: 按账号隔离的客户端状态层，远端星标按仓库 ID 共享已确认的变更。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { notifications as fixtureNotifications, type Repo } from "@/lib/fixtures";
import { RequestFailure } from "./ui/request-failure";
import { browserWrite, readFailure, WriteFailure } from "@/lib/api/browser-write";
import { notificationCursor, notificationFromRemote, type RemoteNotice, type NotificationRecord } from "@/lib/notifications";

type DemoState = {
  remote: boolean;
  notifications: NotificationRecord[];
  unread: string[];
  revision: number;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  refreshNotifications: () => Promise<void>;
  removeNotification: (id: string) => void;
  isStarred: (repo: Repo) => boolean;
  setStar: (repo: Repo, star: boolean) => Promise<void>;
  isWatched: (repo: Repo) => boolean;
  setWatch: (repo: Repo, watch: boolean) => Promise<void>;
  isMuted: (repo: Repo) => boolean;
  setMute: (repo: Repo, mute: boolean) => Promise<void>;
};

const DemoContext = createContext<DemoState | null>(null);

export type NotificationFailureKind = "session_ended" | "notifications_could_not_be_refreshed" | "notification_could_not_be_marked_as_read" | "unable_to_start_a_secure_request";
export class NotificationFailure extends Error {
  constructor(readonly kind: NotificationFailureKind) { super(kind); }
}

export async function notificationPage(after = "0", unread = false, signal?: AbortSignal): Promise<{ items: NotificationRecord[]; nextAfter?: string }> {
  const response = await fetch(`/api/notifications?${new URLSearchParams({ after, limit: "50", unread: String(unread) })}`, { cache: "no-store", signal });
  if (!response.ok) throw await readFailure(response);
  const result = await response.json() as { data: { notifications: RemoteNotice[] }; meta?: { nextAfter?: string } };
  return { items: result.data.notifications.map(notificationFromRemote), nextAfter: result.meta?.nextAfter };
}

export function DemoProvider({ children, initialNotifications = fixtureNotifications, remote = false }: { children: ReactNode; initialNotifications?: NotificationRecord[]; remote?: boolean }) {
  const [expired, setExpired] = useState<WriteFailure>();
  const [notifications, setNotifications] = useState(initialNotifications);
  const [revision, setRevision] = useState(0);
  const sequence = useRef(0);
  const mounted = useRef(true);
  const [starChanges, setStarChanges] = useState(new Map<string, boolean>());
  const [watchChanges, setWatchChanges] = useState(new Map<string, boolean>());
  const [muteChanges, setMuteChanges] = useState(new Map<string, boolean>());
  const repoKey = (repo: Repo) => repo.id ?? `${repo.owner}/${repo.name}`;
  function isStarred(repo: Repo) {
    return starChanges.get(repoKey(repo)) ?? repo.starred ?? false;
  }
  function isWatched(repo: Repo) { return watchChanges.get(repoKey(repo)) ?? repo.watched ?? false; }
  function isMuted(repo: Repo) { return muteChanges.get(repoKey(repo)) ?? repo.muted ?? false; }
  async function setStar(repo: Repo, star: boolean) {
    const name = repo.owner + "/" + repo.name;
    if (remote) {
      const result = await browserWrite<{ preference: { star: boolean } }>(`/api/repos/${name}/preference`, "PATCH", { star });
      if (result.preference.star !== star) throw new Error("Unexpected star state");
    }
    setStarChanges(current => new Map(current).set(repoKey(repo), star));
  }
  async function setPreference(repo: Repo, changes: { watch?: boolean; mute?: boolean }) {
    const name = repo.owner + "/" + repo.name;
    const star = isStarred(repo);
    const watch = changes.watch ?? isWatched(repo);
    const mute = changes.mute ?? isMuted(repo);
    if (remote) {
      const result = await browserWrite<{ preference: { star: boolean; watch: boolean; mute: boolean } }>(
        `/api/repos/${name}/preference`, "PUT", { star, watch, mute },
      );
      if (result.preference.star !== star || result.preference.watch !== watch || result.preference.mute !== mute) {
        throw new Error("Unexpected repository preference state");
      }
    }
    const key = repoKey(repo);
    if (changes.watch !== undefined) setWatchChanges(current => new Map(current).set(key, changes.watch!));
    if (changes.mute !== undefined) setMuteChanges(current => new Map(current).set(key, changes.mute!));
  }
  async function setWatch(repo: Repo, watch: boolean) { await setPreference(repo, { watch }); }
  async function setMute(repo: Repo, mute: boolean) { await setPreference(repo, { mute }); }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; sequence.current += 1; };
  }, []);
  const refreshNotifications = useCallback(async () => {
    if (!remote) return;
    const ticket = ++sequence.current;
    const items: NotificationRecord[] = [];
    let after = "0";
    while (mounted.current && ticket === sequence.current) {
      const page = await notificationPage(after, true).catch(cause => {
        if (mounted.current && ticket === sequence.current && cause instanceof WriteFailure && cause.status === 401) {
          setNotifications([]);
          setExpired(cause);
        }
        throw cause;
      });
      if (!mounted.current || ticket !== sequence.current) return;
      items.push(...page.items);
      const next = notificationCursor(page.items, after, page.nextAfter);
      if (next === null) break;
      after = next;
    }
    if (mounted.current && ticket === sequence.current) setNotifications(items);
  }, [remote]);

  useEffect(() => {
    if (!remote || expired) return;
    let disposed = false;
    const refresh = () => { if (!disposed && document.visibilityState === "visible") void refreshNotifications().catch(() => {}); };
    const timer = setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { disposed = true; sequence.current += 1; clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [remote, refreshNotifications, expired]);

  async function markRead(id: string) {
    if (remote) {
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const proof = await csrf.json() as { data?: { token?: string } };
      if (!csrf.ok || !proof.data?.token) throw new NotificationFailure("unable_to_start_a_secure_request");
      const response = await fetch("/api/notifications/read", {
        method: "POST", headers: { "content-type": "application/json", "x-csrf-token": proof.data.token }, body: JSON.stringify({ id }),
      });
      if (!response.ok) throw new NotificationFailure("notification_could_not_be_marked_as_read");
    }
    if (!mounted.current) return;
    sequence.current += 1;
    setNotifications(items => remote ? items.filter(item => item.id !== id) : items.map(item => item.id === id ? { ...item, unread: false } : item));
    setRevision(value => value + 1);
    if (remote) void refreshNotifications().catch(() => {});
  }
  async function markAllRead() {
    if (remote) {
      try { await browserWrite<void>("/api/notifications/read", "POST", { id: "0" }); }
      catch { throw new NotificationFailure("notification_could_not_be_marked_as_read"); }
    }
    if (!mounted.current) return;
    sequence.current += 1;
    setNotifications(items => items.map(item => ({ ...item, unread: false })));
    setRevision(value => value + 1);
    if (remote) void refreshNotifications().catch(() => {});
  }
  function removeNotification(id: string) {
    sequence.current += 1;
    setNotifications(items => items.filter(item => item.id !== id));
    setRevision(value => value + 1);
  }
  const unread = notifications.filter(item => item.unread).map(item => item.id);
  if (expired) return <main className="mx-auto my-6 w-full max-w-lg px-3"><RequestFailure failure={expired} /></main>;
  return <DemoContext.Provider value={{ remote, notifications, unread, revision, markRead, markAllRead, refreshNotifications, removeNotification, isStarred, setStar, isWatched, setWatch, isMuted, setMute }}>
    {children}
  </DemoContext.Provider>;
}

export function useDemo() {
  const state = useContext(DemoContext);
  if (!state) throw new Error("Missing application provider");
  return state;
}
