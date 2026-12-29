/**
 * [INPUT]: Git 引用列表、仓库默认分支、已有发布和新建标题。
 * [OUTPUT]: 区分分支与同名标签的完整目标引用，以及新建发布的版本标识。
 * [POS]: 服务端准备下拉选项，客户端预览标识，最终由 Git 校验引用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function releaseTargets(refs: string, branch: string, usedTags: string[]) {
  const encoder = new TextEncoder();
  const used = new Set(usedTags);
  const branches: string[] = [];
  const tags: string[] = [];
  for (const line of refs.split("\n")) {
    const match = /^(refs\/(heads|tags)\/([^\s\p{Cc}]+))\s+[a-f0-9]{40}$/u.exec(line);
    if (!match || encoder.encode(match[1]).length > 240) continue;
    const [, ref, type, name] = match;
    if (type === "tags") {
      if (!used.has(name)) tags.push(ref);
    } else if (name === branch) branches.unshift(ref);
    else branches.push(ref);
  }
  return [...branches, ...tags];
}

export function releaseIdentifier(title: string, target: string) {
  if (target.startsWith("refs/tags/")) return target.slice("refs/tags/".length);
  return title.trim()
    .replace(/[\s\p{Cc}~^:?*[\\/]+|@\{|\.{2,}/gu, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .replace(/(?:\.lock[.-]*)+$/i, "");
}
