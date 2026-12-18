/**
 * [INPUT]: 演示通知、仓库路径和单条操作。
 * [OUTPUT]: 仅当前页面生命周期内共享的已读、收藏和关注状态。
 * [POS]: 原型交互层，刷新后恢复初始数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { notifications as fixtureNotifications, type Notification } from "@/lib/fixtures";

type DemoState = {
  notifications: Notification[];
  unread: string[];
  markRead: (id: string) => void;
  starred: string[];
  toggleStar: (repo: string) => void;
  watched: string[];
  toggleWatch: (repo: string) => void;
};

const DemoContext = createContext<DemoState | null>(null);

function useRepoPreference() {
  const [items, setItems] = useState<string[]>([]);
  function toggle(repo: string) {
    setItems(current => current.includes(repo) ? current.filter(item => item !== repo) : [...current, repo]);
  }
  return [items, toggle] as const;
}

export function DemoProvider({ children, initialNotifications = fixtureNotifications }: { children: ReactNode; initialNotifications?: Notification[] }) {
  const [unread, setUnread] = useState(() => initialNotifications.filter(n => n.unread).map(n => n.id));
  const [starred, toggleStar] = useRepoPreference();
  const [watched, toggleWatch] = useRepoPreference();
  function markRead(id: string) {
    setUnread(ids => ids.filter(item => item !== id));
  }
  return <DemoContext.Provider value={{ notifications: initialNotifications, unread, markRead, starred, toggleStar, watched, toggleWatch }}>
    {children}
  </DemoContext.Provider>;
}

export function useDemo() {
  const state = useContext(DemoContext);
  if (!state) throw new Error("Missing workspace provider");
  return state;
}
