/**
 * [INPUT]: 受信附件大小与 SHA-256、上游分块迭代器和请求取消信号。
 * [OUTPUT]: 有界背压下载流，末块仅在长度、摘要与上游正常结束均确认后交付。
 * [POS]: 附件下载完整性边界，校验失败或中断会取消上游并使响应失败。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash } from "node:crypto";
export type AssetFrame = { data?: unknown };
export async function nextAssetFrame(iterator: AsyncIterator<AssetFrame>, cancel: () => void, signal: AbortSignal) {
  if (signal.aborted) { cancel(); throw new Error("Download cancelled."); }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let aborted: (() => void) | undefined;
  try { return await Promise.race([iterator.next(), new Promise<never>((_, reject) => { const stop = () => { cancel(); reject(new Error("Download interrupted.")); }; timer = setTimeout(stop, 30_000); aborted = stop; signal.addEventListener("abort", stop, { once: true }); if (signal.aborted) stop(); })]); }
  finally { if (timer) clearTimeout(timer); if (aborted) signal.removeEventListener("abort", aborted); }
}
export function verifiedAssetBody(iterator: AsyncIterator<AssetFrame>, first: IteratorResult<AssetFrame>, expectedSize: bigint, expectedHash: string, cancel: () => void, signal: AbortSignal) {
  let current = first; let total = BigInt(0); let finished = false; let abort: (() => void) | undefined;
  const cleanup = () => { if (abort) signal.removeEventListener("abort", abort); };
  const hash = createHash("sha256");
  return new ReadableStream<Uint8Array>({
    start(controller) { abort = () => { if (finished) return; finished = true; cleanup(); cancel(); controller.error(new Error("Asset download failed.")); }; signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort(); },
    async pull(controller) {
      if (finished) return;
      try {
        if (current.done) { if (total !== expectedSize || hash.digest("hex") !== expectedHash) throw new Error("Asset checksum failed."); finished = true; cleanup(); controller.close(); return; }
        const value = current.value.data;
        if (!(value instanceof Uint8Array)) throw new Error("Invalid asset frame.");
        const data = new Uint8Array(value); total += BigInt(data.byteLength);
        if (total > expectedSize || data.byteLength > 1024 * 1024) throw new Error("Invalid asset size.");
        hash.update(data);
        current = await nextAssetFrame(iterator, cancel, signal);
        if (current.done) { if (total !== expectedSize || hash.digest("hex") !== expectedHash) throw new Error("Asset checksum failed."); finished = true; cleanup(); controller.enqueue(data); controller.close(); }
        else controller.enqueue(data);
      } catch { finished = true; cleanup(); cancel(); controller.error(new Error("Asset download failed.")); }
    },
    cancel() { finished = true; cleanup(); cancel(); },
  }, { highWaterMark: 0 });
}
