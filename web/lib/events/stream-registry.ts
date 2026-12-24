/**
 * [INPUT]: 会话标识、账号和 SSE 取消回调。
 * [OUTPUT]: 退出时按会话、改密时按账号关闭活动流。
 * [POS]: 连接 Web 会话撤销和进程内仓库事件流。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

type Cancel = () => void;
const streams = new Map<string, { login: string; callbacks: Set<Cancel> }>();

export function registerSessionStream(sessionId: string, login: string, cancel: Cancel): () => void {
  const entry = streams.get(sessionId) ?? { login, callbacks: new Set<Cancel>() };
  entry.callbacks.add(cancel);
  streams.set(sessionId, entry);
  return () => {
    entry.callbacks.delete(cancel);
    if (entry.callbacks.size === 0) streams.delete(sessionId);
  };
}

export function cancelSessionStreams(sessionId: string): void {
  const set = streams.get(sessionId)?.callbacks;
  if (!set) return;
  for (const cancel of [...set]) {
    try { cancel(); } catch { /* cancellation is best effort */ }
  }
  streams.delete(sessionId);
}

export function cancelLoginStreams(login: string): void {
  for (const [id, entry] of streams) {
    if (entry.login === login) cancelSessionStreams(id);
  }
}
