/**
 * [INPUT]: fixture 模式下的保存查询定义。
 * [OUTPUT]: 进程内的保存查询列表与版本化更新。
 * [POS]: Web 原型使用的轻量保存查询存储，真实模式由 OpenGit 持久化。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

export type FixtureSavedSearch = {
  name: string;
  resources: { query: string; kinds: string[]; repos: string[]; revision: string; path: string };
  version: string;
  updated: string;
};

const fixtureGlobal = globalThis as typeof globalThis & { __opengitFixtureSavedSearches?: Map<string, FixtureSavedSearch> };
const saved = fixtureGlobal.__opengitFixtureSavedSearches ?? new Map<string, FixtureSavedSearch>();
fixtureGlobal.__opengitFixtureSavedSearches = saved;

export function listFixtureSavedSearches(): FixtureSavedSearch[] {
  return [...saved.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function getFixtureSavedSearch(name: string): FixtureSavedSearch | undefined {
  return saved.get(name);
}

export function putFixtureSavedSearch(input: Omit<FixtureSavedSearch, "version" | "updated"> & { version?: string }): FixtureSavedSearch {
  const current = saved.get(input.name);
  const expected = input.version ?? "0";
  if (current && expected !== current.version) throw new Error("VERSION_CONFLICT");
  if (!current && expected !== "0") throw new Error("VERSION_CONFLICT");
  const result: FixtureSavedSearch = {
    name: input.name,
    resources: input.resources,
    version: String(current ? Number(current.version) + 1 : 1),
    updated: String(Date.now()),
  };
  saved.set(result.name, result);
  return result;
}

export function deleteFixtureSavedSearch(name: string): boolean {
  return saved.delete(name);
}
