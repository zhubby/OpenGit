/**
 * [INPUT]: Session-bound SSE cancellation callbacks.
 * [OUTPUT]: In-process cancellation for revoked Web sessions.
 * [POS]: Bridges session revocation and active repository event streams.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

type Cancel = () => void;
const streams = new Map<string, Set<Cancel>>();

export function registerSessionStream(sessionId: string, cancel: Cancel): () => void {
  const set = streams.get(sessionId) ?? new Set<Cancel>();
  set.add(cancel);
  streams.set(sessionId, set);
  return () => {
    set.delete(cancel);
    if (set.size === 0) streams.delete(sessionId);
  };
}

export function cancelSessionStreams(sessionId: string): void {
  const set = streams.get(sessionId);
  if (!set) return;
  for (const cancel of [...set]) {
    try { cancel(); } catch { /* cancellation is best effort */ }
  }
  streams.delete(sessionId);
}
