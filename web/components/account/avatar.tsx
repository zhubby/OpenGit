/**
 * [INPUT]: 当前用户实时头像、页面其他作者的账号名和批量头像查询结果。
 * [OUTPUT]: 以同一账号种子绘制的本地像素头像，未设置时按名称生成。
 * [POS]: 顶栏、资料、组织及活动记录共享，查询按页面批量合并。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

type Lookup = (login: string) => Promise<string>;
type Avatars = { login: string; seed: string; lookup?: Lookup };
const Context = createContext<Avatars>({ login: "", seed: "" });

// 在同一次页面渲染中，多个组件可能展示同一位作者。
function pageLookup(): Lookup {
  const resolved = new Map<string, Promise<string>>();
  const pending = new Map<string, (seed: string) => void>();
  async function flush() {
    const batch = Array.from(pending);
    pending.clear();
    for (let i = 0; i < batch.length; i += 80) {
      const group = batch.slice(i, i + 80);
      let seeds: Record<string, string> = {};
      try {
        const query = new URLSearchParams();
        group.forEach(([name]) => query.append("login", name));
        const result = await fetch("/api/account/avatar?" + query, { cache: "no-store" });
        if (result.ok) seeds = (await result.json()).data.seeds ?? {};
      } catch { /* 临时无法读取头像时继续显示默认图案。 */ }
      for (const [name, finish] of group) finish(Object.hasOwn(seeds, name) ? seeds[name] : "");
    }
  }
  return name => {
    const existing = resolved.get(name);
    if (existing) return existing;
    const value = new Promise<string>(resolve => {
      if (pending.size === 0) queueMicrotask(flush);
      pending.set(name, resolve);
    });
    resolved.set(name, value);
    return value;
  };
}

export function AvatarProvider({ login, seed, remote, children }: Avatars & { remote: boolean; children: ReactNode }) {
  const page = usePathname();
  const value = useMemo(() => ({ login, seed, page, lookup: remote ? pageLookup() : undefined }), [login, seed, remote, page]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

const haircuts = [
  ["000111111000","001122222100","011222222210","012221112210","011213333110","011333333310"],
  ["001100011100","012111122210","012222222110","011222221210","012133333110","011333333310"],
  ["000011110000","001122221100","012222222210","011111111110","011333333110","001333333100"],
  ["000011111000","000122222100","001222221110","011222111210","012113333110","011333333310"],
];
const faces = [
  ["011331331310","011333333310","001133233100","000413331400","004441314440","044444144444"],
  ["011131113110","011111311110","001133233100","000413331400","004441314440","044444444444"],
  ["011311331310","011333333310","001133331100","000413331400","004441114440","044444244444"],
];
const skin = ["#ffcf9d", "#ffe0ba", "#bf805d", "#de9968", "#a56146", "#ffbd91"];

function portrait(value: string) {
  let hash = 2166136261;
  for (const character of value) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  const hue = (hash >>> 0) % 360;
  const hair = (hash >>> 10) % 360;
  const palette = [`hsl(${hue} 48% 68%)`, `hsl(${hair} 39% 16%)`, `hsl(${hair} 48% 39%)`,
    skin[(hash >>> 18) % skin.length], `hsl(${(hue + 78) % 360} 48% 30%)`];
  const rows = [...haircuts[(hash >>> 24) % haircuts.length], ...faces[(hash >>> 27) % faces.length]];
  return palette.map((fill, index) => <path key={index} fill={fill} d={rows.map((row, y) =>
    Array.from(row, (cell, x) => Number(cell) === index ? "M" + x + " " + y + "h1v1h-1z" : "").join("")
  ).join("")} />);
}

export function Avatar({ name, seed: explicitSeed, resolve = true }: { name: string; seed?: string; resolve?: boolean }) {
  const { login, seed, lookup } = useContext(Context);
  const account = name.toLowerCase();
  const own = account === login;
  const hasExplicitSeed = typeof explicitSeed === "string" && explicitSeed.length > 0;
  const shouldResolve = resolve && !hasExplicitSeed;
  const [other, setOther] = useState<{ account: string; seed: string }>();
  useEffect(() => {
    if (!shouldResolve || own || !lookup || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(account) || account.endsWith(".") || account.includes("..")) return;
    let active = true;
    lookup(account).then(seed => { if (active) setOther({ account, seed }); });
    return () => { active = false; };
  }, [account, lookup, own, shouldResolve]);
  const chosen = explicitSeed || (own ? seed : other?.account === account ? other.seed : "");
  const pixels = useMemo(() => portrait(chosen || account), [chosen, account]);
  return <svg viewBox="0 0 12 12" shapeRendering="crispEdges" className="size-8" aria-hidden>{pixels}</svg>;
}
