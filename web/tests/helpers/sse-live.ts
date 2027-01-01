/**
 * [INPUT]: 隔离真实 Web 页面、仓库游标与同源事件流。
 * [OUTPUT]: 浏览器 fetch 消费的 SSE 帧、动态重试秒数、游标和可观察断流状态。
 * [POS]: 真实恢复验收工具，不模拟 OpenGit 或替换网络响应。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, type Page } from "@playwright/test";

export type StreamFrame = { name: string; id?: string; data?: Record<string, string | number | boolean> };
export type StreamState = { status: number; frames: StreamFrame[]; ended: boolean; error?: string; retryAfter?: string | null; contentType?: string | null };

export async function openStream(page: Page, repository: string, epoch: string, after: string): Promise<StreamState> {
  await page.evaluate(async ({ repository, epoch, after }) => {
    type State = { status: number; frames: Array<{ name: string; id?: string; data?: Record<string, string | number | boolean> }>; ended: boolean; error?: string; retryAfter?: string | null; contentType?: string | null; controller: AbortController };
    const state: State = { status: 0, frames: [], ended: false, controller: new AbortController() };
    (window as unknown as { acceptanceStream: State }).acceptanceStream = state;
    try {
      const response = await fetch(`${repository}/events?${new URLSearchParams({ epoch })}`, { headers: { "Last-Event-ID": after }, signal: state.controller.signal });
      state.status = response.status;
      state.retryAfter = response.headers.get("retry-after");
      state.contentType = response.headers.get("content-type");
      if (!response.ok || !response.body) { state.ended = true; return; }
      const reader = response.body.getReader();
      void (async () => {
        const decoder = new TextDecoder();
        let pending = "";
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            pending += decoder.decode(chunk.value, { stream: true }).replaceAll("\r\n", "\n");
            let end;
            while ((end = pending.indexOf("\n\n")) >= 0) {
              const frame = pending.slice(0, end);
              pending = pending.slice(end + 2);
              const lines = frame.split("\n");
              const name = lines.find(line => line.startsWith("event: "))?.slice(7);
              if (!name) continue;
              const id = lines.find(line => line.startsWith("id: "))?.slice(4);
              const data = lines.filter(line => line.startsWith("data: ")).map(line => line.slice(6)).join("\n");
              state.frames.push({ name, ...(id ? { id } : {}), ...(data ? { data: JSON.parse(data) } : {}) });
            }
          }
        } catch (error) { state.error = error instanceof Error ? error.name : "stream_error"; }
        finally { state.ended = true; await reader.cancel().catch(() => {}); }
      })();
    } catch (error) { state.error = error instanceof Error ? error.name : "stream_error"; state.ended = true; }
  }, { repository, epoch, after });
  return streamState(page);
}

export async function streamState(page: Page): Promise<StreamState> {
  return page.evaluate(() => {
    const state = (window as unknown as { acceptanceStream: StreamState }).acceptanceStream;
    return { status: state.status, frames: state.frames, ended: state.ended, error: state.error, retryAfter: state.retryAfter, contentType: state.contentType };
  });
}

export async function stopStream(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { acceptanceStream?: { controller: AbortController } }).acceptanceStream?.controller.abort());
  await expect.poll(async () => (await streamState(page)).ended).toBe(true);
}

export async function awaitEvent(page: Page, after: string): Promise<StreamFrame> {
  await expect.poll(async () => (await streamState(page)).frames.some(frame => frame.name === "opengit.event" && frame.id && BigInt(frame.id) > BigInt(after)), { timeout: 12_000 }).toBe(true);
  const state = await streamState(page);
  const event = state.frames.find(frame => frame.name === "opengit.event" && frame.id && BigInt(frame.id) > BigInt(after))!;
  expect(event.data).not.toHaveProperty("detail");
  expect(event.data?.id).toBe(event.id);
  return event;
}
