/**
 * [INPUT]: 描述中输入或从 Markdown 解析的链接和图片地址。
 * [OUTPUT]: 允许显示的链接与无凭据 HTTPS 图片地址。
 * [POS]: 议题、合并请求与发布的富文本编辑和显示共用的 URL 边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function descriptionUrl(value: string, image = false) {
  if (!value || /[\\\s\p{Cc}]/u.test(value) || value.startsWith("//")) return;
  if (!image && /^(?:#|\/|\.\.?\/|mailto:)/i.test(value)) return value;
  if (!/^https?:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.username || url.password || (image && url.protocol !== "https:")) return;
    return value;
  } catch { return; }
}
