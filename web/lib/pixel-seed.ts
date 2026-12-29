/**
 * [INPUT]: 已保存的图标种子或缺省时的账号、组织名称。
 * [OUTPUT]: 稳定的无符号整数，用于选择像素图案与配色。
 * [POS]: 个人头像和组织图标共享的本地绘图工具。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
export function pixelSeed(value: string) {
  let hash = 2166136261;
  for (const character of value) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return hash >>> 0;
}
