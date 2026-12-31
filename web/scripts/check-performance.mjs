/**
 * [INPUT]: 同机、同浏览器、同负载下基准与候选各三份含逐次耗时的 Web 性能报告。
 * [OUTPUT]: 每项耗时的三轮 p95 中位数、上限和退化门禁，样本无效或回收未完成时失败。
 * [POS]: 发布前由 npm run check:performance 调用，不连接任何服务。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const files = process.argv.slice(2);
assert.equal(files.length, 6, "Supply three baseline and three candidate summary.json files");
const reports = await Promise.all(files.map(async file => JSON.parse(await readFile(file, "utf8"))));
assert.equal(new Set(reports.map(report => report.startedAt)).size, 6, "Use six independent runs");
const counts = { repository: 100, issue: 100, eventHistory: 100, homeFcp: 20, homeTtfb: 20, sseDelivery: 20, sseReplay: 20 };
for (const [index, report] of reports.entries()) {
  const reference = reports[index < 3 ? 0 : 3];
  assert.ok(report.probes.live && report.probes.ready && /^[0-9a-f]{64}$/.test(report.artifacts.coreSha256) && report.artifacts.webBuildId);
  assert.deepEqual(report.artifacts, reference.artifacts, "Each group must use a single Core and Web build");
  assert.ok(report.status === "passed" && report.cleanup === true && report.tokenRevoked === true);
  assert.ok(report.tls === true && report.secureCookies === true && !report.slowConsumer, "Use default-rate HTTPS runs");
  assert.ok(Number.isFinite(Date.parse(report.startedAt)) && Date.parse(report.finishedAt) > Date.parse(report.startedAt));
  const perf = report.performance;
  assert.ok(perf.eventsVerified === 42 && perf.activeStreamsAfterCancel === 0);
  for (const key of ["node", "chromium", "os", "arch", "historySize"]) {
    assert.ok(perf[key] && perf[key] === reports[0].performance[key], `Unmatched ${key}`);
  }
  for (const name of ["web", "core"]) {
    const { readyMs, replayMs } = perf.restarts[name];
    assert.ok([readyMs, replayMs].every(value => Number.isFinite(value) && value > 0));
  }
  for (const [name, count] of Object.entries(counts)) {
    const { samples, p50, p95, p99, max } = perf.latencyMs[name];
    const values = perf.samplesMs[name];
    assert.ok(values.length === count && values.every(n => Number.isFinite(n) && n > 0), `Incomplete ${name} samples`);
    const ordered = [...values].sort((a, b) => a - b);
    const rank = p => Number(ordered[Math.ceil(count * p / 100) - 1].toFixed(3));
    assert.deepEqual([p50, p95, p99, max], [50, 95, 99, 100].map(rank), `Inconsistent ${name} percentiles`);
    assert.ok(samples === count && [p50, p95, p99, max].every(Number.isFinite) &&
      p50 > 0 && p50 <= p95 && p95 <= p99 && p99 <= max, `Invalid ${name} samples`);
  }
}

const rows = {};
for (const name of Object.keys(counts)) {
  const median = start => reports.slice(start, start + 3)
    .map(report => report.performance.latencyMs[name].p95).sort((a, b) => a - b)[1];
  const baseline = median(0);
  const candidate = median(3);
  // 给本机毫秒级抖动保留绝对余量，避免小数值把相对差异放大。
  const limit = baseline + Math.max(5, baseline * 0.30);
  rows[name] = { baseline, candidate, limit: Number(limit.toFixed(3)), passed: candidate <= limit };
}
console.table(rows);
if (Object.values(rows).some(row => !row.passed)) process.exitCode = 1;
