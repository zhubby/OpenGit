/**
 * [INPUT]: 私有 OpenGit gRPC 配置、附件对象存储、部署配置、系统运行参数与注册策略、账号邮箱、测试邮件收件地址、用户名和密码或可选 Bearer Token，按登录名只读查询仓库所有者身份。
 * [OUTPUT]: 服务端限定 RPC 客户端，包含代码、资源与符号搜索、主页聚合统计、随机头像、邮件通知与系统邮箱、个人 SSH 密钥管理、议题标签管理和指派候选、仓库 Webhook、导入授权、历史迁移、管理员账号邮箱、仓库、组织与项目管理及统计审计、仓库、组织通知设置、成员候选用户名检索、组织权限及真实评审读写。
 * [POS]: Node BFF 的显式动态 gRPC 边界，保留请求 ID、错误元数据与创建操作回执所需的原协议解码器。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { readFileSync } from "node:fs";
import { isAbsolute, join, dirname, resolve } from "node:path";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { readOpenGitConfig, type OpenGitConfig } from "./config";

type Message = Record<string, unknown>;
type UnaryCallback = (error: grpc.ServiceError | null, response: Message) => void;
type UnaryMethod = (request: Message, metadata: grpc.Metadata, options: grpc.CallOptions, callback: UnaryCallback) => grpc.ClientUnaryCall;
type ServerStreamMethod = (request: Message, metadata: grpc.Metadata) => grpc.ClientReadableStream<Message>;
type ClientStreamMethod = (metadata: grpc.Metadata, callback: UnaryCallback) => grpc.ClientWritableStream<Message>;
type DynamicClient = grpc.Client & Record<string, UnaryMethod>;
type ServiceConstructor = new (target: string, credentials: grpc.ChannelCredentials, options?: grpc.ChannelOptions) => DynamicClient;

export class OpenGitGrpcError extends Error {
  constructor(readonly code: grpc.status, message = "OpenGit request failed.", readonly metadata?: grpc.Metadata) {
    super(message);
    this.name = "OpenGitGrpcError";
  }

  get requestId(): string | undefined {
    const value = this.metadata?.get("x-request-id")[0];
    return typeof value === "string" && /^[A-Za-z0-9._-]{1,96}$/.test(value) ? value : undefined;
  }

  get retryable(): boolean | undefined {
    const value = this.metadata?.get("x-opengit-retryable")[0];
    return value === "true" ? true : value === "false" ? false : undefined;
  }
}

export class OpenGitConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenGitConfigError";
  }
}

function protoPath(config: OpenGitConfig): string {
  if (isAbsolute(config.protoFile)) return config.protoFile;
  const candidates = [
    resolve(process.cwd(), config.protoFile),
    resolve(process.cwd(), "proto/opengit.proto"),
    join(resolve(process.cwd(), ".."), config.protoFile),
  ];
  const candidate = candidates.find((path) => {
    try {
      readFileSync(path, { flag: "r" });
      return true;
    } catch {
      return false;
    }
  });
  if (!candidate) throw new OpenGitConfigError("The configured OpenGit proto file is unavailable.");
  return candidate;
}

function configureTracing() {
  const trace = process.env.OPENGIT_GRPC_TRACE?.trim();
  if (trace) process.env.GRPC_TRACE ??= trace;
  const verbosity = process.env.OPENGIT_GRPC_VERBOSITY?.trim();
  if (verbosity) process.env.GRPC_VERBOSITY ??= verbosity;
}

function credentials(config: OpenGitConfig): grpc.ChannelCredentials {
  if (!config.tls) return grpc.credentials.createInsecure();
  let ca: Buffer | undefined;
  if (config.caFile) {
    try {
      ca = readFileSync(config.caFile);
    } catch {
      throw new OpenGitConfigError("The configured OpenGit CA file is unavailable.");
    }
  }
  return grpc.credentials.createSsl(ca);
}

let cached: { key: string; client: DynamicClient; definition: ReturnType<typeof loadSync> } | undefined;

// 仅解码已授权的建单、评论、发布结果，类型由 BFF 指定。
export function decodeCreatedResource(type: "opengit.v1.Item" | "opengit.v1.Discussion" | "opengit.v1.Release", result: Buffer): Message {
  const message = cached?.definition[type];
  if (!message || !("deserialize" in message) || typeof message.deserialize !== "function") throw new OpenGitConfigError("Missing response type.");
  return message.deserialize(result) as Message;
}

function clientFor(config: OpenGitConfig): DynamicClient {
  configureTracing();
  const path = protoPath(config);
  const key = `${config.target}|${config.tls}|${config.serverName ?? ""}|${config.caFile ?? ""}|${path}`;
  if (cached?.key === key) return cached.client;

  const definition = loadSync(path, {
    includeDirs: [dirname(path)],
    keepCase: false,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
    bytes: Buffer,
  });
  const loaded = grpc.loadPackageDefinition(definition) as unknown as Record<string, unknown>;
  const namespace = (loaded["opengit.v1"] ?? (loaded.opengit as Record<string, unknown> | undefined)?.v1) as Record<string, unknown> | undefined;
  const service = namespace?.OpenGit;
  if (!service) throw new OpenGitConfigError("The OpenGit service is missing from the configured proto.");
  const client = new (service as ServiceConstructor)(config.target, credentials(config), config.serverName ? {
    "grpc.ssl_target_name_override": config.serverName,
  } : undefined);
  cached = { key, client, definition };
  return client;
}

function metadata(token: string | undefined, requestId: string | undefined, idempotencyKey?: string): grpc.Metadata {
  const result = new grpc.Metadata();
  if (token) result.set("authorization", `Bearer ${token}`);
  if (requestId && /^[A-Za-z0-9._-]{1,96}$/.test(requestId)) result.set("x-request-id", requestId);
  if (idempotencyKey) result.set("idempotency-key", idempotencyKey);
  return result;
}

function unary(client: DynamicClient, method: string, request: Message, token?: string, requestId?: string, idempotencyKey?: string): Promise<Message> {
  const rpcName = method.charAt(0).toUpperCase() + method.slice(1);
  const call = client[rpcName];
  if (!call) throw new OpenGitConfigError(`OpenGit method ${rpcName} is unavailable.`);
  return new Promise((resolveResponse, reject) => {
    // 测试邮件与 S3 测试、启用操作需要等待 Core 完成外部请求。
    const timeout = ["sendTestEmail", "testObjectStorage", "updateObjectStorageSettings"].includes(method) ? 30_000 : 5_000;
    call.call(client, request, metadata(token, requestId, idempotencyKey), { deadline: new Date(Date.now() + timeout) }, (error, response) => {
      if (error) {
        reject(new OpenGitGrpcError(error.code, "OpenGit request failed.", error.metadata));
        return;
      }
      resolveResponse(response ?? {});
    });
  });
}

export type ReadonlyOpenGitClient = {
  createRepository(token: string, input: Message, requestId?: string, idempotencyKey?: string): Promise<Message>;
  transferRepository(token: string, input: Message, requestId?: string): Promise<Message>;
  forkRepository(token: string, input: Message, requestId?: string): Promise<Message>;
  syncFork(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteRepository(token: string, input: Message, requestId?: string): Promise<Message>;
  restoreRepository(token: string, input: Message, requestId?: string): Promise<Message>;
  purgeRepository(token: string, input: Message, requestId?: string): Promise<Message>;
  authorizeRepositoryImport(token: string, input: Message, requestId?: string): Promise<Message>;
  revokeRepositoryImport(token: string, input: Message, requestId?: string): Promise<Message>;
  submitPlatformTask(token: string, input: Message, requestId?: string): Promise<Message>;
  getPlatformTask(token: string, input: Message, requestId?: string): Promise<Message>;
  listPlatformTasks(token: string, input: Message, requestId?: string): Promise<Message>;
  cancelPlatformTask(token: string, input: Message, requestId?: string): Promise<Message>;
  retryPlatformTask(token: string, input: Message, requestId?: string): Promise<Message>;
  claimPlatformTask(token: string, input: Message, requestId?: string): Promise<Message>;
  renewPlatformTask(token: string, input: Message, requestId?: string): Promise<Message>;
  releasePlatformTask(token: string, input: Message, requestId?: string): Promise<Message>;
  completePlatformTask(token: string, input: Message, requestId?: string): Promise<Message>;
  failPlatformTask(token: string, input: Message, requestId?: string): Promise<Message>;
  isPlatformTaskCancelled(token: string, input: Message, requestId?: string): Promise<Message>;
  importHistory(token: string, input: Message, requestId?: string): Promise<Message>;
  listHistoryMappings(token: string, input: Message, requestId?: string): Promise<Message>;
  listReviewPage(token: string, input: Message, requestId?: string): Promise<Message>;
  updateRepository(token: string, input: Message, requestId?: string): Promise<Message>;
  listWebhooks(token: string, input: Message, requestId?: string): Promise<Message>;
  createWebhook(token: string, input: Message, requestId?: string): Promise<Message>;
  updateWebhook(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteWebhook(token: string, input: Message, requestId?: string): Promise<Message>;
  createOrganization(token: string, input: Message, requestId?: string): Promise<Message>;
  listOrganizations(token: string, input: Message, requestId?: string): Promise<Message>;
  adminListOrganizations(token: string, input: Message, requestId?: string): Promise<Message>;
  adminGetOrganization(token: string, input: Message, requestId?: string): Promise<Message>;
  adminUpdateOrganization(token: string, input: Message, requestId?: string): Promise<Message>;
  adminDeleteOrganization(token: string, input: Message, requestId?: string): Promise<Message>;
  updateOrganization(token: string, input: Message, requestId?: string): Promise<Message>;
  renameOrganization(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteOrganization(token: string, input: Message, requestId?: string): Promise<Message>;
  setMember(token: string, input: Message, requestId?: string): Promise<Message>;
  listMembers(token: string, input: Message, requestId?: string): Promise<Message>;
  listUsers(token: string, input: Message, requestId?: string): Promise<Message>;
  adminListUsers(token: string, input: Message, requestId?: string): Promise<Message>;
  adminListRepositories(token: string, input: Message, requestId?: string): Promise<Message>;
  adminCreateRepository(token: string, input: Message, requestId?: string): Promise<Message>;
  adminUpdateRepository(token: string, input: Message, requestId?: string): Promise<Message>;
  adminSetRepositoryDeleted(token: string, input: Message, requestId?: string): Promise<Message>;
  adminCreateUser(token: string, input: Message, requestId?: string): Promise<Message>;
  adminSetUserRole(token: string, input: Message, requestId?: string): Promise<Message>;
  adminDeleteUser(token: string, input: Message, requestId?: string): Promise<Message>;
  setDisabled(token: string, input: Message, requestId?: string): Promise<Message>;
  mintToken(token: string, input: Message, requestId?: string): Promise<Message>;
  prepareServiceTokenRotation(token: string, input: Message, requestId?: string): Promise<Message>;
  rotateServiceToken(token: string, input: Message, requestId?: string): Promise<Message>;
  revokeToken(token: string, input: Message, requestId?: string): Promise<Message>;
  setTeamMember(token: string, input: Message, requestId?: string): Promise<Message>;
  setTeamParent(token: string, input: Message, requestId?: string): Promise<Message>;
  setOrgDefault(token: string, input: Message, requestId?: string): Promise<Message>;
  getOrgPolicy(token: string, input: Message, requestId?: string): Promise<Message>;
  getOrgNotificationSettings(token: string, input: Message, requestId?: string): Promise<Message>;
  updateOrgNotificationSettings(token: string, input: Message, requestId?: string): Promise<Message>;
  setCollaborator(token: string, input: Message, requestId?: string): Promise<Message>;
  listCollaborators(token: string, input: Message, requestId?: string): Promise<Message>;
  setPathRule(token: string, input: Message, requestId?: string): Promise<Message>;
  listPathRules(token: string, input: Message, requestId?: string): Promise<Message>;
  setRules(token: string, input: Message, requestId?: string): Promise<Message>;
  setRefRule(token: string, input: Message, requestId?: string): Promise<Message>;
  getRefPolicy(token: string, input: Message, requestId?: string): Promise<Message>;
  listRefRules(token: string, input: Message, requestId?: string): Promise<Message>;
  listIssueAssignees(token: string, input: Message, requestId?: string): Promise<Message>;
  setAssignees(token: string, input: Message, requestId?: string): Promise<Message>;
  listMetadata(token: string, input: Message, requestId?: string): Promise<Message>;
  putLabel(token: string, input: Message, requestId?: string): Promise<Message>;
  createMergeRequest(token: string, input: Message, requestId?: string): Promise<Message>;
  crossMerge(token: string, input: Message, requestId?: string): Promise<Message>;
  refreshCrossMerge(token: string, input: Message, requestId?: string): Promise<Message>;
  review(token: string, input: Message, requestId?: string): Promise<Message>;
  unapprove(token: string, input: Message, requestId?: string): Promise<Message>;
  listReviews(token: string, input: Message, requestId?: string): Promise<Message>;
  listReviewHistory(token: string, input: Message, requestId?: string): Promise<Message>;
  listMergeVersions(token: string, input: Message, requestId?: string): Promise<Message>;
  listChecks(token: string, input: Message, requestId?: string): Promise<Message>;
  mergeStatus(token: string, input: Message, requestId?: string): Promise<Message>;
  merge(token: string, input: Message, requestId?: string): Promise<Message>;
  mergeWith(token: string, input: Message, requestId?: string): Promise<Message>;
  mergePreview(token: string, input: Message, requestId?: string): Promise<Message>;
  listMergeQueue(token: string, input: Message, requestId?: string): Promise<Message>;
  cancelMerge(token: string, input: Message, requestId?: string): Promise<Message>;
  retryMerge(token: string, input: Message, requestId?: string): Promise<Message>;
  createRelease(token: string, input: Message, requestId?: string, idempotencyKey?: string): Promise<Message>;
  updateRelease(token: string, input: Message, requestId?: string): Promise<Message>;
  listReleases(token: string, input: Message, requestId?: string): Promise<Message>;
  getRelease(token: string, input: Message, requestId?: string): Promise<Message>;
  listAssets(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteRelease(token: string, input: Message, requestId?: string): Promise<Message>;
  generateReleaseNotes(token: string, input: Message, requestId?: string): Promise<Message>;
  getReleaseProvenance(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteAsset(token: string, input: Message, requestId?: string): Promise<Message>;
  upload(token: string, requestId: string | undefined, callback: UnaryCallback): grpc.ClientWritableStream<Message>;
  download(token: string, input: Message, requestId?: string): grpc.ClientReadableStream<Message>;
  passwordLogin(input: Message, requestId?: string): Promise<Message>;
  beginPasswordLogin(input: Message, requestId?: string): Promise<Message>;
  completePasswordLogin(input: Message, requestId?: string): Promise<Message>;
  getTwoFactorStatus(token: string, requestId?: string): Promise<Message>;
  beginTwoFactorSetup(token: string, input: Message, requestId?: string): Promise<Message>;
  confirmTwoFactorSetup(token: string, input: Message, requestId?: string): Promise<Message>;
  disableTwoFactor(token: string, input: Message, requestId?: string): Promise<Message>;
  register(input: Message, requestId?: string): Promise<Message>;
  registerWithEmailVerification(input: Message, requestId?: string): Promise<Message>;
  requestAccountEmailVerification(token: string, requestId?: string): Promise<Message>;
  verifyAccountEmail(input: Message, requestId?: string): Promise<Message>;
  requestPasswordReset(input: Message, requestId?: string): Promise<Message>;
  completePasswordReset(input: Message, requestId?: string): Promise<Message>;
  changePassword(token: string, input: Message, requestId?: string): Promise<Message>;
  health(requestId?: string): Promise<Message>;
  stats(token: string, requestId?: string): Promise<Message>;
  getMonitoring(token: string, requestId?: string): Promise<Message>;
  audit(token: string, input: Message, requestId?: string): Promise<Message>;
  profile(token: string, requestId?: string): Promise<Message>;
  profileByLogin(token: string, login: string): Promise<Message>;
  getPublicProfile(token: string, input: Message, requestId?: string): Promise<Message>;
  updatePublicProfile(token: string, input: Message, requestId?: string): Promise<Message>;
  getPinnedRepositories(token: string, requestId?: string): Promise<Message>;
  updatePinnedRepositories(token: string, input: Message, requestId?: string): Promise<Message>;
  getHomeStats(token: string, input: Message, requestId?: string): Promise<Message>;
  randomizeAvatar(token: string, requestId?: string): Promise<Message>;
  getAvatars(token: string, input: Message, requestId?: string): Promise<Message>;
  getSystemSettings(token: string, requestId?: string): Promise<Message>;
  getObjectStorageSettings(token: string, requestId?: string): Promise<Message>;
  updateObjectStorageSettings(token: string, input: Message, requestId?: string): Promise<Message>;
  testObjectStorage(token: string, input: Message, requestId?: string): Promise<Message>;
  getDeploymentSettings(token: string, requestId?: string): Promise<Message>;
  getRegistrationPolicy(token: string, requestId?: string): Promise<Message>;
  updateSystemSettings(token: string, input: Message, requestId?: string): Promise<Message>;
  updateDeploymentSettings(token: string, input: Message, requestId?: string): Promise<Message>;
  updateRegistrationPolicy(token: string, input: Message, requestId?: string): Promise<Message>;
  getEventStreamLimits(token: string, requestId?: string): Promise<Message>;
  getMailSettings(token: string, requestId?: string): Promise<Message>;
  updateMailSettings(token: string, input: Message, requestId?: string): Promise<Message>;
  sendTestEmail(token: string, recipient: string, requestId?: string): Promise<Message>;
  getAccountEmail(token: string, requestId?: string): Promise<Message>;
  updateAccountEmail(token: string, input: Message, requestId?: string): Promise<Message>;
  getEmailPreferences(token: string, requestId?: string): Promise<Message>;
  updateEmailPreferences(token: string, input: Message, requestId?: string): Promise<Message>;
  verifyEmail(token: string, input: Message, requestId?: string): Promise<Message>;
  getUserPreferences(token: string, requestId?: string): Promise<Message>;
  updateUserPreferences(token: string, input: Message, requestId?: string): Promise<Message>;
  listKeyUsage(token: string, requestId?: string): Promise<Message>;
  addSshKey(token: string, input: { title: string; publicKey: string }, requestId?: string): Promise<Message>;
  setSshKeyExpiry(token: string, input: { id: string; expires: string }, requestId?: string): Promise<Message>;
  deleteSshKey(token: string, input: { id: string }, requestId?: string): Promise<Message>;
  listTokens(token: string, requestId?: string): Promise<Message>;
  getCapabilities(token: string, input: Message, requestId?: string): Promise<Message>;
  getOperationReceipt(token: string, input: Message, requestId?: string): Promise<Message>;
  listRepositories(token: string, input: Message, requestId?: string): Promise<Message>;
  adminListProjects(token: string, input: Message, requestId?: string): Promise<Message>;
  adminCreateProject(token: string, input: Message, requestId?: string): Promise<Message>;
  adminUpdateProject(token: string, input: Message, requestId?: string): Promise<Message>;
  adminDeleteProject(token: string, input: Message, requestId?: string): Promise<Message>;
  createProject(token: string, input: Message, requestId?: string): Promise<Message>;
  getProject(token: string, input: Message, requestId?: string): Promise<Message>;
  listProjects(token: string, input: Message, requestId?: string): Promise<Message>;
  updateProject(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteProject(token: string, input: Message, requestId?: string): Promise<Message>;
  listProjectColumns(token: string, input: Message, requestId?: string): Promise<Message>;
  createProjectColumn(token: string, input: Message, requestId?: string): Promise<Message>;
  updateProjectColumn(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteProjectColumn(token: string, input: Message, requestId?: string): Promise<Message>;
  listProjectIterations(token: string, input: Message, requestId?: string): Promise<Message>;
  createProjectIteration(token: string, input: Message, requestId?: string): Promise<Message>;
  updateProjectIteration(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteProjectIteration(token: string, input: Message, requestId?: string): Promise<Message>;
  listProjectItems(token: string, input: Message, requestId?: string): Promise<Message>;
  addProjectItem(token: string, input: Message, requestId?: string): Promise<Message>;
  updateProjectItem(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteProjectItem(token: string, input: Message, requestId?: string): Promise<Message>;
  getSearchIndexStatus(token: string, input: Message, requestId?: string): Promise<Message>;
  rebuildSearchIndex(token: string, input: Message, requestId?: string): Promise<Message>;
  createBackup(token: string, input: Message, requestId?: string): Promise<Message>;
  runMaintenance(token: string, input: Message, requestId?: string): Promise<Message>;
  addDeployKey(token: string, input: Message, requestId?: string): Promise<Message>;
  listDeployKeys(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteDeployKey(token: string, input: Message, requestId?: string): Promise<Message>;
  rotateDeployKey(token: string, input: Message, requestId?: string): Promise<Message>;
  verifySignature(token: string, input: Message, requestId?: string): Promise<Message>;
  commitFile(token: string, input: Message, requestId?: string): Promise<Message>;
  commitFiles(token: string, input: Message, requestId?: string): Promise<Message>;
  applyCommit(token: string, input: Message, requestId?: string): Promise<Message>;
  restoreRef(token: string, input: Message, requestId?: string): Promise<Message>;
  listDeletedRefs(token: string, input: Message, requestId?: string): Promise<Message>;
  createForumCategory(token: string, input: Message, requestId?: string): Promise<Message>;
  listForumCategories(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteForumCategory(token: string, input: Message, requestId?: string): Promise<Message>;
  createForumTopic(token: string, input: Message, requestId?: string): Promise<Message>;
  getForumTopic(token: string, input: Message, requestId?: string): Promise<Message>;
  listForumTopics(token: string, input: Message, requestId?: string): Promise<Message>;
  updateForumTopic(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteForumTopic(token: string, input: Message, requestId?: string): Promise<Message>;
  createForumReply(token: string, input: Message, requestId?: string): Promise<Message>;
  listForumReplies(token: string, input: Message, requestId?: string): Promise<Message>;
  updateForumReply(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteForumReply(token: string, input: Message, requestId?: string): Promise<Message>;
  putWikiPage(token: string, input: Message, requestId?: string): Promise<Message>;
  getWikiPage(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteWikiPage(token: string, input: Message, requestId?: string): Promise<Message>;
  restoreWikiPage(token: string, input: Message, requestId?: string): Promise<Message>;
  listWikiPages(token: string, input: Message, requestId?: string): Promise<Message>;
  listWikiHistory(token: string, input: Message, requestId?: string): Promise<Message>;
  getRepository(token: string, input: Message, requestId?: string): Promise<Message>;
  getRepositoryCodeStats(token: string, input: Message, requestId?: string): Promise<Message>;
  getPreference(token: string, input: Message, requestId?: string): Promise<Message>;
  setPreference(token: string, input: Message, requestId?: string): Promise<Message>;
  readCode(token: string, input: Message, requestId?: string): Promise<Message>;
  changeRef(token: string, input: Message, requestId?: string): Promise<Message>;
  downloadLfs(token: string, input: Message, requestId?: string): grpc.ClientReadableStream<Message>;
  searchCode(token: string, input: Message, requestId?: string): Promise<Message>;
  searchResources(token: string, input: Message, requestId?: string): Promise<Message>;
  searchSymbols(token: string, input: Message, requestId?: string): Promise<Message>;
  saveSearch(token: string, input: Message, requestId?: string): Promise<Message>;
  getSavedSearch(token: string, input: Message, requestId?: string): Promise<Message>;
  listSavedSearches(token: string, input: Message, requestId?: string): Promise<Message>;
  runSavedSearch(token: string, input: Message, requestId?: string): Promise<Message>;
  runSavedResourcesSearch(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteSavedSearch(token: string, input: Message, requestId?: string): Promise<Message>;
  listItems(token: string, input: Message, requestId?: string): Promise<Message>;
  createIssue(token: string, input: Message, requestId?: string, idempotencyKey?: string): Promise<Message>;
  updateItem(token: string, input: Message, requestId?: string): Promise<Message>;
  comment(token: string, input: Message, requestId?: string, idempotencyKey?: string): Promise<Message>;
  resolveDiscussion(token: string, input: Message, requestId?: string): Promise<Message>;
  deleteComment(token: string, input: Message, requestId?: string): Promise<Message>;
  setRelation(token: string, input: Message, requestId?: string): Promise<Message>;
  listRelations(token: string, input: Message, requestId?: string): Promise<Message>;
  putMilestone(token: string, input: Message, requestId?: string): Promise<Message>;
  getItem(token: string, input: Message, requestId?: string): Promise<Message>;
  listCommentPage(token: string, input: Message, requestId?: string): Promise<Message>;
  listComments(token: string, input: Message, requestId?: string): Promise<Message>;
  bindIssueAttachments(token: string, input: Message, requestId?: string): Promise<Message>;
  listIssueAttachments(token: string, input: Message, requestId?: string): Promise<Message>;
  uploadIssueAttachment(token: string, requestId: string | undefined, callback: UnaryCallback): grpc.ClientWritableStream<Message>;
  downloadIssueAttachment(token: string, input: Message, requestId?: string): grpc.ClientReadableStream<Message>;
  timeline(token: string, input: Message, requestId?: string): Promise<Message>;
  listNotifications(token: string, input: Message, requestId?: string): Promise<Message>;
  markRead(token: string, input: Message, requestId?: string): Promise<Message>;
  listEvents(token: string, input: Message, requestId?: string): Promise<Message>;
  subscribe(token: string, input: Message, requestId?: string): grpc.ClientReadableStream<Message>;
  archive(token: string, input: Message, requestId?: string): grpc.ClientReadableStream<Message>;
};

export function openGitClient(): ReadonlyOpenGitClient {
  const config = readOpenGitConfig();
  if (!config) throw new OpenGitConfigError("OpenGit upstream is not configured.");
  const client = clientFor(config);
  return {
    createRepository: (token, input, requestId, key) => unary(client, "createRepository", input, token, requestId, key),
    transferRepository: (token, input, requestId) => unary(client, "transferRepository", input, token, requestId),
    forkRepository: (token, input, requestId) => unary(client, "forkRepository", input, token, requestId),
    syncFork: (token, input, requestId) => unary(client, "syncFork", input, token, requestId),
    deleteRepository: (token, input, requestId) => unary(client, "deleteRepository", input, token, requestId),
    restoreRepository: (token, input, requestId) => unary(client, "restoreRepository", input, token, requestId),
    purgeRepository: (token, input, requestId) => unary(client, "purgeRepository", input, token, requestId),
    authorizeRepositoryImport: (token, input, requestId) => unary(client, "authorizeRepositoryImport", input, token, requestId),
    revokeRepositoryImport: (token, input, requestId) => unary(client, "revokeRepositoryImport", input, token, requestId),
    submitPlatformTask: (token, input, requestId) => unary(client, "submitPlatformTask", input, token, requestId),
    getPlatformTask: (token, input, requestId) => unary(client, "getPlatformTask", input, token, requestId),
    listPlatformTasks: (token, input, requestId) => unary(client, "listPlatformTasks", input, token, requestId),
    cancelPlatformTask: (token, input, requestId) => unary(client, "cancelPlatformTask", input, token, requestId),
    retryPlatformTask: (token, input, requestId) => unary(client, "retryPlatformTask", input, token, requestId),
    claimPlatformTask: (token, input, requestId) => unary(client, "claimPlatformTask", input, token, requestId),
    renewPlatformTask: (token, input, requestId) => unary(client, "renewPlatformTask", input, token, requestId),
    releasePlatformTask: (token, input, requestId) => unary(client, "releasePlatformTask", input, token, requestId),
    completePlatformTask: (token, input, requestId) => unary(client, "completePlatformTask", input, token, requestId),
    failPlatformTask: (token, input, requestId) => unary(client, "failPlatformTask", input, token, requestId),
    isPlatformTaskCancelled: (token, input, requestId) => unary(client, "isPlatformTaskCancelled", input, token, requestId),
    importHistory: (token, input, requestId) => unary(client, "importHistory", input, token, requestId),
    listHistoryMappings: (token, input, requestId) => unary(client, "listHistoryMappings", input, token, requestId),
    listReviewPage: (token, input, requestId) => unary(client, "listReviewPage", input, token, requestId),
    updateRepository: (token, input, requestId) => unary(client, "updateRepository", input, token, requestId),
    listWebhooks: (token, input, requestId) => unary(client, "listWebhooks", input, token, requestId),
    createWebhook: (token, input, requestId) => unary(client, "createWebhook", input, token, requestId),
    updateWebhook: (token, input, requestId) => unary(client, "updateWebhook", input, token, requestId),
    deleteWebhook: (token, input, requestId) => unary(client, "deleteWebhook", input, token, requestId),
    createOrganization: (token, input, requestId) => unary(client, "createOrganization", input, token, requestId),
    listOrganizations: (token, input, requestId) => unary(client, "listOrganizations", input, token, requestId),
    adminListOrganizations: (token, input, requestId) => unary(client, "adminListOrganizations", input, token, requestId),
    adminGetOrganization: (token, input, requestId) => unary(client, "adminGetOrganization", input, token, requestId),
    adminUpdateOrganization: (token, input, requestId) => unary(client, "adminUpdateOrganization", input, token, requestId),
    adminDeleteOrganization: (token, input, requestId) => unary(client, "adminDeleteOrganization", input, token, requestId),
    updateOrganization: (token, input, requestId) => unary(client, "updateOrganization", input, token, requestId),
    renameOrganization: (token, input, requestId) => unary(client, "renameOrganization", input, token, requestId),
    deleteOrganization: (token, input, requestId) => unary(client, "deleteOrganization", input, token, requestId),
    setMember: (token, input, requestId) => unary(client, "setMember", input, token, requestId),
    listMembers: (token, input, requestId) => unary(client, "listMembers", input, token, requestId),
    listUsers: (token, input, requestId) => unary(client, "listUsers", input, token, requestId),
    adminListUsers: (token, input, requestId) => unary(client, "adminListUsers", input, token, requestId),
    adminListRepositories: (token, input, requestId) => unary(client, "adminListRepositories", input, token, requestId),
    adminCreateRepository: (token, input, requestId) => unary(client, "adminCreateRepository", input, token, requestId),
    adminUpdateRepository: (token, input, requestId) => unary(client, "adminUpdateRepository", input, token, requestId),
    adminSetRepositoryDeleted: (token, input, requestId) => unary(client, "adminSetRepositoryDeleted", input, token, requestId),
    adminCreateUser: (token, input, requestId) => unary(client, "adminCreateUser", input, token, requestId),
    adminSetUserRole: (token, input, requestId) => unary(client, "adminSetUserRole", input, token, requestId),
    adminDeleteUser: (token, input, requestId) => unary(client, "adminDeleteUser", input, token, requestId),
    setDisabled: (token, input, requestId) => unary(client, "setDisabled", input, token, requestId),
    mintToken: (token, input, requestId) => unary(client, "mintToken", input, token, requestId),
    prepareServiceTokenRotation: (token, input, requestId) => unary(client, "prepareServiceTokenRotation", input, token, requestId),
    rotateServiceToken: (token, input, requestId) => unary(client, "rotateServiceToken", input, token, requestId),
    revokeToken: (token, input, requestId) => unary(client, "revokeToken", input, token, requestId),
    setTeamMember: (token, input, requestId) => unary(client, "setTeamMember", input, token, requestId),
    setTeamParent: (token, input, requestId) => unary(client, "setTeamParent", input, token, requestId),
    setOrgDefault: (token, input, requestId) => unary(client, "setOrgDefault", input, token, requestId),
    getOrgPolicy: (token, input, requestId) => unary(client, "getOrgPolicy", input, token, requestId),
    getOrgNotificationSettings: (token, input, requestId) => unary(client, "getOrgNotificationSettings", input, token, requestId),
    updateOrgNotificationSettings: (token, input, requestId) => unary(client, "updateOrgNotificationSettings", input, token, requestId),
    setCollaborator: (token, input, requestId) => unary(client, "setCollaborator", input, token, requestId),
    listCollaborators: (token, input, requestId) => unary(client, "listCollaborators", input, token, requestId),
    setPathRule: (token, input, requestId) => unary(client, "setPathRule", input, token, requestId),
    listPathRules: (token, input, requestId) => unary(client, "listPathRules", input, token, requestId),
    setRules: (token, input, requestId) => unary(client, "setRules", input, token, requestId),
    setRefRule: (token, input, requestId) => unary(client, "setRefRule", input, token, requestId),
    getRefPolicy: (token, input, requestId) => unary(client, "getRefPolicy", input, token, requestId),
    listRefRules: (token, input, requestId) => unary(client, "listRefRules", input, token, requestId),
    listIssueAssignees: (token, input, requestId) => unary(client, "listIssueAssignees", input, token, requestId),
    setAssignees: (token, input, requestId) => unary(client, "setAssignees", input, token, requestId),
    listMetadata: (token, input, requestId) => unary(client, "listMetadata", input, token, requestId),
    putLabel: (token, input, requestId) => unary(client, "putLabel", input, token, requestId),
    createMergeRequest: (token, input, requestId) => unary(client, "createMergeRequest", input, token, requestId),
    crossMerge: (token, input, requestId) => unary(client, "crossMerge", input, token, requestId),
    refreshCrossMerge: (token, input, requestId) => unary(client, "refreshCrossMerge", input, token, requestId),
    review: (token, input, requestId) => unary(client, "review", input, token, requestId),
    unapprove: (token, input, requestId) => unary(client, "unapprove", input, token, requestId),
    listReviews: (token, input, requestId) => unary(client, "listReviews", input, token, requestId),
    listReviewHistory: (token, input, requestId) => unary(client, "listReviewHistory", input, token, requestId),
    listMergeVersions: (token, input, requestId) => unary(client, "listMergeVersions", input, token, requestId),
    listChecks: (token, input, requestId) => unary(client, "listChecks", input, token, requestId),
    mergeStatus: (token, input, requestId) => unary(client, "mergeStatus", input, token, requestId),
    merge: (token, input, requestId) => unary(client, "merge", input, token, requestId),
    mergeWith: (token, input, requestId) => unary(client, "mergeWith", input, token, requestId),
    mergePreview: (token, input, requestId) => unary(client, "mergePreview", input, token, requestId),
    listMergeQueue: (token, input, requestId) => unary(client, "listMergeQueue", input, token, requestId),
    cancelMerge: (token, input, requestId) => unary(client, "cancelMerge", input, token, requestId),
    retryMerge: (token, input, requestId) => unary(client, "retryMerge", input, token, requestId),
    createRelease: (token, input, requestId, idempotencyKey) => unary(client, "createRelease", input, token, requestId, idempotencyKey),
    updateRelease: (token, input, requestId) => unary(client, "updateRelease", input, token, requestId),
    listReleases: (token, input, requestId) => unary(client, "listReleases", input, token, requestId),
    getRelease: (token, input, requestId) => unary(client, "getRelease", input, token, requestId),
    listAssets: (token, input, requestId) => unary(client, "listAssets", input, token, requestId),
    deleteRelease: (token, input, requestId) => unary(client, "deleteRelease", input, token, requestId),
    generateReleaseNotes: (token, input, requestId) => unary(client, "generateReleaseNotes", input, token, requestId),
    getReleaseProvenance: (token, input, requestId) => unary(client, "getReleaseProvenance", input, token, requestId),
    deleteAsset: (token, input, requestId) => unary(client, "deleteAsset", input, token, requestId),
    upload: (token, requestId, callback) => {
      const call = client.Upload as unknown as ClientStreamMethod;
      if (typeof call !== "function") throw new OpenGitConfigError("OpenGit method upload is unavailable.");
      return call.call(client, metadata(token, requestId), callback);
    },
    download: (token, input, requestId) => {
      const call = client.Download as unknown as ServerStreamMethod;
      if (typeof call !== "function") throw new OpenGitConfigError("OpenGit method download is unavailable.");
      return call.call(client, input, metadata(token, requestId));
    },
    passwordLogin: (input, requestId) => unary(client, "passwordLogin", input, undefined, requestId),
    beginPasswordLogin: (input, requestId) => unary(client, "beginPasswordLogin", input, undefined, requestId),
    completePasswordLogin: (input, requestId) => unary(client, "completePasswordLogin", input, undefined, requestId),
    getTwoFactorStatus: (token, requestId) => unary(client, "getTwoFactorStatus", {}, token, requestId),
    beginTwoFactorSetup: (token, input, requestId) => unary(client, "beginTwoFactorSetup", input, token, requestId),
    confirmTwoFactorSetup: (token, input, requestId) => unary(client, "confirmTwoFactorSetup", input, token, requestId),
    disableTwoFactor: (token, input, requestId) => unary(client, "disableTwoFactor", input, token, requestId),
    register: (input, requestId) => unary(client, "register", input, undefined, requestId),
    registerWithEmailVerification: (input, requestId) => unary(client, "registerWithEmailVerification", input, undefined, requestId),
    requestAccountEmailVerification: (token, requestId) => unary(client, "requestAccountEmailVerification", {}, token, requestId),
    verifyAccountEmail: (input, requestId) => unary(client, "verifyAccountEmail", input, undefined, requestId),
    requestPasswordReset: (input, requestId) => unary(client, "requestPasswordReset", input, undefined, requestId),
    completePasswordReset: (input, requestId) => unary(client, "completePasswordReset", input, undefined, requestId),
    changePassword: (token, input, requestId) => unary(client, "changePassword", input, token, requestId),
    health: (requestId) => unary(client, "health", {}, undefined, requestId),
    stats: (token, requestId) => unary(client, "stats", {}, token, requestId),
    getMonitoring: (token, requestId) => unary(client, "getMonitoring", {}, token, requestId),
    audit: (token, input, requestId) => unary(client, "audit", input, token, requestId),
    profile: (token, requestId) => unary(client, "profile", {}, token, requestId),
    profileByLogin: (token, login) => unary(client, "profile", { login }, token),
    getPublicProfile: (token, input, requestId) => unary(client, "getPublicProfile", input, token, requestId),
    updatePublicProfile: (token, input, requestId) => unary(client, "updatePublicProfile", input, token, requestId),
    getPinnedRepositories: (token, requestId) => unary(client, "getPinnedRepositories", {}, token, requestId),
    updatePinnedRepositories: (token, input, requestId) => unary(client, "updatePinnedRepositories", input, token, requestId),
    getHomeStats: (token, input, requestId) => unary(client, "getHomeStats", input, token, requestId),
    randomizeAvatar: (token, requestId) => unary(client, "randomizeAvatar", {}, token, requestId),
    getAvatars: (token, input, requestId) => unary(client, "getAvatars", input, token, requestId),
    getSystemSettings: (token, requestId) => unary(client, "getSystemSettings", {}, token, requestId),
    getObjectStorageSettings: (token, requestId) => unary(client, "getObjectStorageSettings", {}, token, requestId),
    updateObjectStorageSettings: (token, input, requestId) => unary(client, "updateObjectStorageSettings", input, token, requestId),
    testObjectStorage: (token, input, requestId) => unary(client, "testObjectStorage", input, token, requestId),
    getDeploymentSettings: (token, requestId) => unary(client, "getDeploymentSettings", {}, token, requestId),
    getRegistrationPolicy: (token, requestId) => unary(client, "getRegistrationPolicy", {}, token, requestId),
    updateSystemSettings: (token, input, requestId) => unary(client, "updateSystemSettings", input, token, requestId),
    updateDeploymentSettings: (token, input, requestId) => unary(client, "updateDeploymentSettings", input, token, requestId),
    updateRegistrationPolicy: (token, input, requestId) => unary(client, "updateRegistrationPolicy", input, token, requestId),
    getEventStreamLimits: (token, requestId) => unary(client, "getEventStreamLimits", {}, token, requestId),
    getMailSettings: (token, requestId) => unary(client, "getMailSettings", {}, token, requestId),
    updateMailSettings: (token, input, requestId) => unary(client, "updateMailSettings", input, token, requestId),
    sendTestEmail: (token, recipient, requestId) => unary(client, "sendTestEmail", { recipient }, token, requestId),
    getAccountEmail: (token, requestId) => unary(client, "getAccountEmail", {}, token, requestId),
    updateAccountEmail: (token, input, requestId) => unary(client, "updateAccountEmail", input, token, requestId),
    getEmailPreferences: (token, requestId) => unary(client, "getEmailPreferences", {}, token, requestId),
    updateEmailPreferences: (token, input, requestId) => unary(client, "updateEmailPreferences", input, token, requestId),
    verifyEmail: (token, input, requestId) => unary(client, "verifyEmail", input, token, requestId),
    getUserPreferences: (token, requestId) => unary(client, "getUserPreferences", {}, token, requestId),
    updateUserPreferences: (token, input, requestId) => unary(client, "updateUserPreferences", input, token, requestId),
    listKeyUsage: (token, requestId) => unary(client, "listKeyUsage", {}, token, requestId),
    addSshKey: (token, input, requestId) => unary(client, "addSshKey", input, token, requestId),
    setSshKeyExpiry: (token, input, requestId) => unary(client, "setSshKeyExpiry", input, token, requestId),
    deleteSshKey: (token, input, requestId) => unary(client, "deleteSshKey", input, token, requestId),
    listTokens: (token, requestId) => unary(client, "listTokens", {}, token, requestId),
    getCapabilities: (token, input, requestId) => unary(client, "getCapabilities", input, token, requestId),
    getOperationReceipt: (token, input, requestId) => unary(client, "getOperationReceipt", input, token, requestId),
    listRepositories: (token, input, requestId) => unary(client, "listRepositories", input, token, requestId),
    adminListProjects: (token, input, requestId) => unary(client, "adminListProjects", input, token, requestId),
    adminCreateProject: (token, input, requestId) => unary(client, "adminCreateProject", input, token, requestId),
    adminUpdateProject: (token, input, requestId) => unary(client, "adminUpdateProject", input, token, requestId),
    adminDeleteProject: (token, input, requestId) => unary(client, "adminDeleteProject", input, token, requestId),
    createProject: (token, input, requestId) => unary(client, "createProject", input, token, requestId),
    getProject: (token, input, requestId) => unary(client, "getProject", input, token, requestId),
    listProjects: (token, input, requestId) => unary(client, "listProjects", input, token, requestId),
    updateProject: (token, input, requestId) => unary(client, "updateProject", input, token, requestId),
    deleteProject: (token, input, requestId) => unary(client, "deleteProject", input, token, requestId),
    listProjectColumns: (token, input, requestId) => unary(client, "listProjectColumns", input, token, requestId),
    createProjectColumn: (token, input, requestId) => unary(client, "createProjectColumn", input, token, requestId),
    updateProjectColumn: (token, input, requestId) => unary(client, "updateProjectColumn", input, token, requestId),
    deleteProjectColumn: (token, input, requestId) => unary(client, "deleteProjectColumn", input, token, requestId),
    listProjectIterations: (token, input, requestId) => unary(client, "listProjectIterations", input, token, requestId),
    createProjectIteration: (token, input, requestId) => unary(client, "createProjectIteration", input, token, requestId),
    updateProjectIteration: (token, input, requestId) => unary(client, "updateProjectIteration", input, token, requestId),
    deleteProjectIteration: (token, input, requestId) => unary(client, "deleteProjectIteration", input, token, requestId),
    listProjectItems: (token, input, requestId) => unary(client, "listProjectItems", input, token, requestId),
    addProjectItem: (token, input, requestId) => unary(client, "addProjectItem", input, token, requestId),
    updateProjectItem: (token, input, requestId) => unary(client, "updateProjectItem", input, token, requestId),
    deleteProjectItem: (token, input, requestId) => unary(client, "deleteProjectItem", input, token, requestId),
    getSearchIndexStatus: (token, input, requestId) => unary(client, "getSearchIndexStatus", input, token, requestId),
    rebuildSearchIndex: (token, input, requestId) => unary(client, "rebuildSearchIndex", input, token, requestId),
    createBackup: (token, input, requestId) => unary(client, "createBackup", input, token, requestId),
    runMaintenance: (token, input, requestId) => unary(client, "runMaintenance", input, token, requestId),
    addDeployKey: (token, input, requestId) => unary(client, "addDeployKey", input, token, requestId),
    listDeployKeys: (token, input, requestId) => unary(client, "listDeployKeys", input, token, requestId),
    deleteDeployKey: (token, input, requestId) => unary(client, "deleteDeployKey", input, token, requestId),
    rotateDeployKey: (token, input, requestId) => unary(client, "rotateDeployKey", input, token, requestId),
    verifySignature: (token, input, requestId) => unary(client, "verifySignature", input, token, requestId),
    commitFile: (token, input, requestId) => unary(client, "commitFile", input, token, requestId),
    commitFiles: (token, input, requestId) => unary(client, "commitFiles", input, token, requestId),
    applyCommit: (token, input, requestId) => unary(client, "applyCommit", input, token, requestId),
    restoreRef: (token, input, requestId) => unary(client, "restoreRef", input, token, requestId),
    listDeletedRefs: (token, input, requestId) => unary(client, "listDeletedRefs", input, token, requestId),
    createForumCategory: (token, input, requestId) => unary(client, "createForumCategory", input, token, requestId),
    listForumCategories: (token, input, requestId) => unary(client, "listForumCategories", input, token, requestId),
    deleteForumCategory: (token, input, requestId) => unary(client, "deleteForumCategory", input, token, requestId),
    createForumTopic: (token, input, requestId) => unary(client, "createForumTopic", input, token, requestId),
    getForumTopic: (token, input, requestId) => unary(client, "getForumTopic", input, token, requestId),
    listForumTopics: (token, input, requestId) => unary(client, "listForumTopics", input, token, requestId),
    updateForumTopic: (token, input, requestId) => unary(client, "updateForumTopic", input, token, requestId),
    deleteForumTopic: (token, input, requestId) => unary(client, "deleteForumTopic", input, token, requestId),
    createForumReply: (token, input, requestId) => unary(client, "createForumReply", input, token, requestId),
    listForumReplies: (token, input, requestId) => unary(client, "listForumReplies", input, token, requestId),
    updateForumReply: (token, input, requestId) => unary(client, "updateForumReply", input, token, requestId),
    deleteForumReply: (token, input, requestId) => unary(client, "deleteForumReply", input, token, requestId),
    putWikiPage: (token, input, requestId) => unary(client, "putWikiPage", input, token, requestId),
    getWikiPage: (token, input, requestId) => unary(client, "getWikiPage", input, token, requestId),
    deleteWikiPage: (token, input, requestId) => unary(client, "deleteWikiPage", input, token, requestId),
    restoreWikiPage: (token, input, requestId) => unary(client, "restoreWikiPage", input, token, requestId),
    listWikiPages: (token, input, requestId) => unary(client, "listWikiPages", input, token, requestId),
    listWikiHistory: (token, input, requestId) => unary(client, "listWikiHistory", input, token, requestId),
    getRepository: (token, input, requestId) => unary(client, "getRepository", input, token, requestId),
    getRepositoryCodeStats: (token, input, requestId) => unary(client, "getRepositoryCodeStats", input, token, requestId),
    getPreference: (token, input, requestId) => unary(client, "getPreference", input, token, requestId),
    setPreference: (token, input, requestId) => unary(client, "setPreference", input, token, requestId),
    readCode: (token, input, requestId) => unary(client, "readCode", input, token, requestId),
    changeRef: (token, input, requestId) => unary(client, "changeRef", input, token, requestId),
    downloadLfs: (token, input, requestId) => {
      const call = client.DownloadLfs as unknown as ServerStreamMethod;
      if (typeof call !== "function") throw new OpenGitConfigError("OpenGit method DownloadLfs is unavailable.");
      return call.call(client, input, metadata(token, requestId));
    },
    searchCode: (token, input, requestId) => unary(client, "searchCode", input, token, requestId),
    searchResources: (token, input, requestId) => unary(client, "searchResources", input, token, requestId),
    searchSymbols: (token, input, requestId) => unary(client, "searchSymbols", input, token, requestId),
    saveSearch: (token, input, requestId) => unary(client, "saveSearch", input, token, requestId),
    getSavedSearch: (token, input, requestId) => unary(client, "getSavedSearch", input, token, requestId),
    listSavedSearches: (token, input, requestId) => unary(client, "listSavedSearches", input, token, requestId),
    runSavedSearch: (token, input, requestId) => unary(client, "runSavedSearch", input, token, requestId),
    runSavedResourcesSearch: (token, input, requestId) => unary(client, "runSavedResourcesSearch", input, token, requestId),
    deleteSavedSearch: (token, input, requestId) => unary(client, "deleteSavedSearch", input, token, requestId),
    listItems: (token, input, requestId) => unary(client, "listItems", input, token, requestId),
    createIssue: (token, input, requestId, idempotencyKey) => unary(client, "createIssue", input, token, requestId, idempotencyKey),
    updateItem: (token, input, requestId) => unary(client, "updateItem", input, token, requestId),
    comment: (token, input, requestId, idempotencyKey) => unary(client, "comment", input, token, requestId, idempotencyKey),
    resolveDiscussion: (token, input, requestId) => unary(client, "resolveDiscussion", input, token, requestId),
    deleteComment: (token, input, requestId) => unary(client, "deleteComment", input, token, requestId),
    setRelation: (token, input, requestId) => unary(client, "setRelation", input, token, requestId),
    listRelations: (token, input, requestId) => unary(client, "listRelations", input, token, requestId),
    putMilestone: (token, input, requestId) => unary(client, "putMilestone", input, token, requestId),
    getItem: (token, input, requestId) => unary(client, "getItem", input, token, requestId),
    listCommentPage: (token, input, requestId) => unary(client, "listCommentPage", input, token, requestId),
    listComments: (token, input, requestId) => unary(client, "listComments", input, token, requestId),
    bindIssueAttachments: (token, input, requestId) => unary(client, "bindIssueAttachments", input, token, requestId),
    listIssueAttachments: (token, input, requestId) => unary(client, "listIssueAttachments", input, token, requestId),
    uploadIssueAttachment: (token, requestId, callback) => {
      const call = client.UploadIssueAttachment as unknown as ClientStreamMethod;
      if (typeof call !== "function") throw new OpenGitConfigError("OpenGit method uploadIssueAttachment is unavailable.");
      return call.call(client, metadata(token, requestId), callback);
    },
    downloadIssueAttachment: (token, input, requestId) => {
      const call = client.DownloadIssueAttachment as unknown as ServerStreamMethod;
      if (typeof call !== "function") throw new OpenGitConfigError("OpenGit method downloadIssueAttachment is unavailable.");
      return call.call(client, input, metadata(token, requestId));
    },
    timeline: (token, input, requestId) => unary(client, "timeline", input, token, requestId),
    listNotifications: (token, input, requestId) => unary(client, "listNotifications", input, token, requestId),
    markRead: (token, input, requestId) => unary(client, "markRead", input, token, requestId),
    listEvents: (token, input, requestId) => unary(client, "listEvents", input, token, requestId),
    subscribe: (token, input, requestId) => {
      const call = client.Subscribe as unknown as ServerStreamMethod;
      if (typeof call !== "function") throw new OpenGitConfigError("OpenGit method subscribe is unavailable.");
      return call.call(client, input, metadata(token, requestId));
    },
    archive: (token, input, requestId) => {
      const call = client.Archive as unknown as ServerStreamMethod;
      if (typeof call !== "function") throw new OpenGitConfigError("OpenGit method archive is unavailable.");
      return call.call(client, input, metadata(token, requestId));
    },
  };
}
