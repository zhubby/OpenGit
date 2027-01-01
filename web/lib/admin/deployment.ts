/**
 * [INPUT]: Core 的部署快照与 Web 本机保存的配置。
 * [OUTPUT]: 可编辑的四组设置、实际生效值和不含密钥的状态。
 * [POS]: 系统配置表单与管理员 BFF 共享的公开字段。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export type DeploymentNetwork = {
  grpcPort: number; gitHttpPort: number; gitSshPort: number; metricsPort: number; tlsProfile: string;
};
export type CoreDeployment = {
  revision: string;
  webhookOrigins: string[]; inheritWebhooks: boolean;
  network: DeploymentNetwork;
  runtime: {
    active: DeploymentNetwork; applied: DeploymentNetwork;
    tlsEnabled: boolean; tlsProfiles: string[]; overridesDisabled: boolean;
  };
  database: "sqlite" | "postgres"; storageReady: boolean; backupConfigured: boolean;
  bootstrapConfigured: boolean; webhookCaConfigured: boolean;
};
export type WebOrigins = { webOrigin: string; gitHttpOrigin: string; gitSshOrigin: string };
export type WebDeploymentInput = WebOrigins & { revision: string; restrictImports: boolean; importOrigins: string[] };
export type WebDeployment = WebDeploymentInput & {
  active: WebOrigins; applied: WebOrigins; overridesDisabled: boolean;
  sessionKeyConfigured: boolean; importsEnabled: boolean;
};
export type DeploymentSettings = { core: CoreDeployment; web: WebDeployment };

type Fields = Record<string, unknown>;
function record(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function revision(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d{0,19})$/.test(value)
    && BigInt(value) <= BigInt("18446744073709551615");
}

function profile(value: unknown): value is string {
  return typeof value === "string" && (value === "" || /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value));
}

function port(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 65535;
}

function networkFields(value: unknown): DeploymentNetwork | null {
  if (!record(value)) return null;
  const { grpcPort, gitHttpPort, gitSshPort, metricsPort, tlsProfile } = value;
  if (!port(grpcPort) || !port(gitHttpPort) || !port(gitSshPort) || !port(metricsPort) || !profile(tlsProfile)) return null;
  return { grpcPort, gitHttpPort, gitSshPort, metricsPort, tlsProfile };
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string" && item.length <= 512);
}

export function projectCoreDeployment(value: Fields): CoreDeployment {
  const { runtime, database, webhookOrigins, inheritWebhooks, storageReady, backupConfigured, bootstrapConfigured, webhookCaConfigured } = value;
  const network = networkFields(value.network);
  if (!record(runtime) || !network || !revision(value.revision) || !strings(webhookOrigins)
    || !webhookOrigins.every(origin => /^https?:\/\/[^\s/?#@\\%*,]+$/.test(origin))
    || (database !== "sqlite" && database !== "postgres") || typeof inheritWebhooks !== "boolean"
    || typeof storageReady !== "boolean" || typeof backupConfigured !== "boolean"
    || typeof bootstrapConfigured !== "boolean" || typeof webhookCaConfigured !== "boolean") throw new Error("Invalid deployment status");
  const active = networkFields(runtime.active);
  const applied = networkFields(runtime.applied);
  const { tlsEnabled, tlsProfiles, overridesDisabled } = runtime;
  if (!active || !applied || !strings(tlsProfiles) || !tlsProfiles.every(name => !!name && profile(name))
    || typeof tlsEnabled !== "boolean" || typeof overridesDisabled !== "boolean") throw new Error("Invalid listener status");
  return {
    revision: value.revision, network, runtime: { active, applied, tlsEnabled, tlsProfiles, overridesDisabled },
    webhookOrigins, inheritWebhooks, database,
    storageReady, backupConfigured, bootstrapConfigured, webhookCaConfigured,
  };
}

export const deploymentFields = ["section", "revision", "network", "inheritWebhooks", "webhookOrigins",
  "restrictImports", "importOrigins", "webOrigin", "gitHttpOrigin", "gitSshOrigin"] as const;

export function deploymentChange(input: Fields) {
  const { section, revision: version, inheritWebhooks, webhookOrigins, restrictImports, importOrigins, webOrigin, gitHttpOrigin, gitSshOrigin } = input;
  if (!revision(version)) return null;
  const count = Object.keys(input).length;
  switch (section) {
    case "network": {
      const network = networkFields(input.network);
      if (count !== 3 || !network || !record(input.network) || Object.keys(input.network).length !== 5) return null;
      return { scope: "core" as const, patch: { revision: version, network } };
    }
    case "webhooks":
      if (count !== 4 || typeof inheritWebhooks !== "boolean" || !strings(webhookOrigins)
        || webhookOrigins.length > (inheritWebhooks ? 0 : 64)) return null;
      return { scope: "core" as const, patch: { revision: version, webhooks: { inheritWebhooks, webhookOrigins } } };
    case "imports":
      if (count !== 4 || typeof restrictImports !== "boolean" || !strings(importOrigins) || importOrigins.length > 32) return null;
      return { scope: "web" as const, patch: { revision: version, restrictImports, importOrigins } };
    case "origins":
      if (count !== 5 || typeof webOrigin !== "string" || typeof gitHttpOrigin !== "string" || typeof gitSshOrigin !== "string") return null;
      return { scope: "web" as const, patch: { revision: version, webOrigin, gitHttpOrigin, gitSshOrigin } };
    default: return null;
  }
}

export function deploymentPreview(): DeploymentSettings {
  const network = { grpcPort: 0, gitHttpPort: 0, gitSshPort: 0, metricsPort: 0, tlsProfile: "" };
  const defaults = { webOrigin: "", gitHttpOrigin: "", gitSshOrigin: "" };
  return {
    core: {
      revision: "0", network, inheritWebhooks: true, webhookOrigins: [],
      runtime: { active: { ...network, grpcPort: 50051, gitHttpPort: 8443, gitSshPort: 2222 },
        applied: network, tlsEnabled: true, tlsProfiles: [], overridesDisabled: false },
      database: "sqlite", storageReady: true, backupConfigured: false, bootstrapConfigured: false, webhookCaConfigured: false,
    },
    web: {
      revision: "0", restrictImports: false, importOrigins: [], ...defaults,
      active: { webOrigin: "https://git.example.org", gitHttpOrigin: "https://git.example.org:8443", gitSshOrigin: "ssh://git.example.org:2222" },
      applied: defaults, overridesDisabled: false, sessionKeyConfigured: true, importsEnabled: false,
    },
  };
}
