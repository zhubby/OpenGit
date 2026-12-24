/**
 * [INPUT]: 主页统计 RPC 响应或演示数据。
 * [OUTPUT]: 严格校验后的时间桶、语言分布和工作项统计。
 * [POS]: P2-2 主页统计的 Web 投影，拒绝不安全的 int64 或未约束的数组。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { currentSession } from "@/lib/auth/session";
import { openGitClient } from "@/lib/opengit/grpc";

const MAX_INT64 = BigInt("9223372036854775807");
const MAX_BUCKETS = 365;
const MAX_LANGUAGES = 128;

export type HomeStatsBucket = { start: string; end: string; commits: string };
export type HomeLanguageStat = { language: string; files: string };
export type HomeStats = {
  from: string;
  to: string;
  windowDays: string;
  bucketDays: string;
  timezone: string;
  branchScope: string;
  eventTypes: string[];
  commitTrend: HomeStatsBucket[];
  languages: HomeLanguageStat[];
  totalContributions: string;
  repositories: string;
  openIssues: string;
  openMergeRequests: string;
  sampled: boolean;
  truncated: boolean;
  visibilityVersion: string;
  languageFilter: string;
};

function int64(value: unknown, label: string): string {
  const text = String(value ?? "");
  if (!/^(?:0|[1-9]\d*)$/.test(text) || BigInt(text) > MAX_INT64) throw new Error(`Invalid ${label}.`);
  return text;
}

function boundedText(value: unknown, label: string, max: number): string {
  const text = String(value ?? "");
  if (text.length > max || [...text].some(char => char.codePointAt(0)! <= 0x1f)) throw new Error(`Invalid ${label}.`);
  return text;
}

function projectBucket(value: unknown): HomeStatsBucket {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return { start: int64(row.start, "bucket start"), end: int64(row.end, "bucket end"), commits: int64(row.commits, "bucket commits") };
}

function projectLanguage(value: unknown): HomeLanguageStat {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return { language: boundedText(row.language, "language", 64), files: int64(row.files, "language files") };
}

export function projectHomeStats(value: Record<string, unknown>): HomeStats {
  const commitTrend = Array.isArray(value.commitTrend) ? value.commitTrend : [];
  const languages = Array.isArray(value.languages) ? value.languages : [];
  if (commitTrend.length > MAX_BUCKETS || languages.length > MAX_LANGUAGES) throw new Error("Home statistics are too large.");
  const windowDays = int64(value.windowDays, "window days");
  const bucketDays = int64(value.bucketDays, "bucket days");
  if (!(["1", "7", "30"] as string[]).includes(bucketDays) || BigInt(windowDays) < BigInt("1") || BigInt(windowDays) > BigInt("365")) throw new Error("Invalid home statistics window.");
  const timezone = boundedText(value.timezone, "timezone", 32);
  if (timezone !== "UTC") throw new Error("Unsupported home statistics timezone.");
  return {
    from: int64(value.from, "statistics start"), to: int64(value.to, "statistics end"), windowDays, bucketDays,
    timezone, branchScope: boundedText(value.branchScope, "branch scope", 32),
    eventTypes: Array.isArray(value.eventTypes) ? value.eventTypes.map(item => boundedText(item, "event type", 32)) : [],
    commitTrend: commitTrend.map(projectBucket), languages: languages.map(projectLanguage),
    totalContributions: int64(value.totalContributions, "total contributions"), repositories: int64(value.repositories, "repositories"),
    openIssues: int64(value.openIssues, "open issues"), openMergeRequests: int64(value.openMergeRequests, "open merge requests"),
    sampled: value.sampled === true, truncated: value.truncated === true,
    visibilityVersion: boundedText(value.visibilityVersion, "visibility version", 128),
    languageFilter: boundedText(value.languageFilter, "language filter", 64),
  };
}

function fixtureStats(): HomeStats {
  const commits = Array.from({ length: 90 }, () => "0");
  const total = commits.reduce((sum, value) => sum + BigInt(value), BigInt("0")).toString();
  const now = Math.floor(Date.now() / 1000);
  return projectHomeStats({
    from: String(now - 90 * 86400), to: String(now), windowDays: "90", bucketDays: "1", timezone: "UTC", branchScope: "default",
    eventTypes: ["commit"], commitTrend: commits.map((commits, index) => ({ start: String(now - (90 - index) * 86400), end: String(now - (89 - index) * 86400), commits })),
    languages: [{ language: "TypeScript", files: "18" }, { language: "Rust", files: "11" }, { language: "CSS", files: "7" }],
    totalContributions: total, repositories: "3", openIssues: "3", openMergeRequests: "2", sampled: false, truncated: false,
    visibilityVersion: "fixture", languageFilter: "",
  });
}

export async function readHomeStats(): Promise<HomeStats> {
  if (process.env.OPENGIT_WEB_DATA_SOURCE !== "remote") return fixtureStats();
  const session = await currentSession();
  if (!session) throw new Error("A valid session is required.");
  return projectHomeStats(await openGitClient().getHomeStats(session.token, { windowDays: "90", bucketDays: "1", timezone: "UTC", language: "" }));
}
