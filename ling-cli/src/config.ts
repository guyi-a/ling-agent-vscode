import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import {
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const packageRoot = path.resolve(
  fileURLToPath(new URL("..", import.meta.url)),
);
export const repoRoot = path.resolve(packageRoot, "..");

export function packageVersion(): string {
  try {
    const raw = fs.readFileSync(
      path.join(packageRoot, "package.json"),
      "utf8",
    );
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export type ApprovalMode = "manual" | "accept-write" | "auto";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type ApiProtocol =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages";

export interface ProviderModelConfig {
  id: string;
  label?: string;
  contextWindowTokens?: number;
  defaultEffort?: Effort;
  supportsVision?: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  api: ApiProtocol;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  models: ProviderModelConfig[];
}

export interface LingConfig {
  version?: number;
  activeProviderId?: string;
  activeModelId?: string;
  providers?: ProviderConfig[];
  // Derived from the active provider/model when loaded from disk; kept for
  // compatibility with existing callers and v1 configs.
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  api?: string;
  provider?: string;
  effort?: string;
  maxSteps?: number;
  maxParallelTools?: number;
  commandTimeoutSeconds?: number;
  approvalTimeoutSeconds?: number;
  contextWindowTokens?: number;
  keepLastUserTurns?: number;
  embeddingModel?: string;
  embeddingBaseUrl?: string;
  embeddingApiKey?: string;
  computerUseEnabled?: boolean;
  computerSessionTtlSeconds?: number;
  computerSessionIdleSeconds?: number;
  computerDeniedApps?: string;
  computerAuditEnabled?: boolean;
  browserBridgePort?: number;
  [key: string]: unknown;
}

export interface ModelSelection {
  providerId: string;
  providerName: string;
  modelId: string;
  modelLabel: string;
  api: ApiProtocol;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  contextWindowTokens: number;
  supportsVision?: boolean;
  effort: Effort;
  compositeId: string;
}

export interface SelectionOverrides {
  provider?: string;
  model?: string;
  baseUrl?: string;
  api?: ApiProtocol;
  effort?: Effort;
  /** True when the user explicitly chose effort rather than inheriting. */
  effortExplicit?: boolean;
  contextWindowTokens?: number;
}

export interface CliOptions {
  workspace: string;
  mode: ApprovalMode;
  provider?: string;
  model?: string;
  effort: Effort;
  api?: ApiProtocol;
  baseUrl?: string;
  storageRoot?: string;
  debugLog?: string;
  python?: string;
  /** Task to submit as soon as the TUI is mounted. */
  prompt?: string;
  resume: boolean;
  check: boolean;
  noColor: boolean;
  help: boolean;
  version: boolean;
}

export interface SidecarLaunch {
  kind: "exe" | "python";
  command: string;
  args: string[];
  cwd: string;
}

const API_PROTOCOL_DEFAULTS: Record<
  ApiProtocol,
  { model: string; baseUrl: string }
> = {
  "openai-completions": {
    model: "deepseek-flash",
    baseUrl: "https://api.deepseek.com/v1",
  },
  "openai-responses": {
    model: "gpt-4.1",
    baseUrl: "https://api.openai.com/v1",
  },
  "anthropic-messages": {
    model: "deepseek-flash",
    baseUrl: "https://api.deepseek.com/anthropic",
  },
};

const CLEARED_ENV = [
  "LING_API_KEY",
  "LING_API_HEADERS",
  "DEEPSEEK_API_KEY",
  "OPENAI_API_KEY",
  "LING_MODEL",
  "LING_API_BASE_URL",
  "LING_API_PROTOCOL",
  "LING_PROVIDER",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_MODEL",
  "LING_SKILLS_ROOT",
  "LING_MAX_STEPS",
  "LING_MAX_PARALLEL_TOOLS",
  "LING_COMMAND_TIMEOUT_SECONDS",
  "LING_APPROVAL_TIMEOUT_SECONDS",
  "LING_CONTEXT_WINDOW_TOKENS",
  "LING_SUPPORTS_VISION",
  "LING_KEEP_LAST_USER_TURNS",
  "LING_BROWSER_BRIDGE_PORT",
  "LING_EMBEDDING_MODEL",
  "LING_EMBEDDING_BASE_URL",
  "LING_EMBEDDING_API_KEY",
  "LING_COMPUTER_ENABLED",
  "LING_COMPUTER_SESSION_TTL_SECONDS",
  "LING_COMPUTER_SESSION_IDLE_SECONDS",
  "LING_COMPUTER_DENIED_APPS",
  "LING_COMPUTER_AUDIT_ENABLED",
  "LING_STORAGE_ROOT",
  "LING_ORCA_SKILLS_ROOT",
  "ORCA_CHAT_SCRATCH_DIR",
];

export function defaultConfigPath(): string {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    return appData
      ? path.join(appData, "Ling", "config.json")
      : path.join(
          os.homedir(),
          "AppData",
          "Roaming",
          "Ling",
          "config.json",
        );
  }
  const configHome = process.env.XDG_CONFIG_HOME;
  return configHome
    ? path.join(configHome, "ling-agent", "config.json")
    : path.join(os.homedir(), ".config", "ling-agent", "config.json");
}

export function legacyConfigPaths(): string[] {
  if (process.platform === "win32") {
    return [];
  }
  if (process.platform === "darwin") {
    return [
      path.join(
        os.homedir(),
        "Library",
        "Application Support",
        "Ling",
        "config.json",
      ),
    ];
  }
  const configHome = process.env.XDG_CONFIG_HOME;
  return [
    configHome
      ? path.join(configHome, "ling", "config.json")
      : path.join(os.homedir(), ".config", "ling", "config.json"),
  ];
}

function resolveExistingConfigPath(): string {
  const canonical = defaultConfigPath();
  if (fs.existsSync(canonical)) {
    return canonical;
  }
  for (const legacy of legacyConfigPaths()) {
    if (fs.existsSync(legacy)) {
      return legacy;
    }
  }
  return canonical;
}

export function loadConfig(configPath?: string): LingConfig {
  const target = configPath ?? resolveExistingConfigPath();
  let raw: string;
  try {
    raw = fs.readFileSync(target, "utf8");
  } catch {
    throw new Error(
      `Ling config not found at ${target}. Configure Ling in VS Code first.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Ling config is not valid JSON: ${target}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Ling config must be a JSON object: ${target}`);
  }
  return normalizeConfig(parsed as Record<string, unknown>);
}

export function loadConfigIfExists(configPath?: string): LingConfig {
  const target = configPath ?? resolveExistingConfigPath();
  return fs.existsSync(target) ? loadConfig(target) : {};
}

export async function readConfigRecord(
  configPath = defaultConfigPath(),
): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Ling config is not valid JSON: ${configPath}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Ling config must be a JSON object: ${configPath}`);
  }
  return parsed as Record<string, unknown>;
}

async function writeConfigRecordFile(
  record: Record<string, unknown>,
  configPath: string,
): Promise<void> {
  await mkdir(path.dirname(configPath), { recursive: true });
  const data = `${JSON.stringify(record, null, 2)}\n`;
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, data, { encoding: "utf8", mode: 0o600 });
  try {
    await rename(tempPath, configPath);
  } catch {
    await writeFile(configPath, data, { encoding: "utf8", mode: 0o600 });
    try {
      await unlink(tempPath);
    } catch {
      // Best-effort cleanup.
    }
  }
  try {
    await chmod(configPath, 0o600);
  } catch {
    // Windows does not map POSIX modes directly.
  }
}

export async function writeConfigRecord(
  record: Record<string, unknown>,
  configPath = defaultConfigPath(),
): Promise<void> {
  await mkdir(path.dirname(configPath), { recursive: true });
  const release = await acquireConfigLock(`${configPath}.lock`);
  try {
    await writeConfigRecordFile(record, configPath);
  } finally {
    await release();
  }
}

/**
 * Merge provider edits against a base snapshot while holding the shared config
 * lock. Concurrent edits to different providers are preserved; concurrent
 * edits to the same provider are rejected.
 */
export async function writeMergedConfigRecord(
  baseRecord: Record<string, unknown>,
  nextRecord: Record<string, unknown>,
  configPath = defaultConfigPath(),
): Promise<Record<string, unknown>> {
  const normalizedBase = normalizeConfig(baseRecord);
  const normalizedNext = normalizeConfig(nextRecord);
  await mkdir(path.dirname(configPath), { recursive: true });
  const release = await acquireConfigLock(`${configPath}.lock`);
  try {
    const rawCurrent = await readConfigRecord(configPath);
    const current =
      Object.keys(rawCurrent).length > 0
        ? normalizeConfig(rawCurrent)
        : normalizedBase;
    const providers = mergeProviderLists(
      normalizedBase.providers ?? [],
      current.providers ?? [],
      normalizedNext.providers ?? [],
    );
    const merged = normalizeConfig({
      ...normalizedNext,
      providers,
      activeProviderId: normalizedNext.activeProviderId,
      activeModelId: normalizedNext.activeModelId,
    });
    const record = serializeConfigRecord(merged);
    await writeConfigRecordFile(record, configPath);
    return record;
  } finally {
    await release();
  }
}

const CONFIG_LOCK_TIMEOUT_MS = 5_000;
const CONFIG_LOCK_MALFORMED_GRACE_MS = 30_000;

/** Acquire an exclusive config lock; live owners are never preempted by age. */
export async function acquireConfigLock(
  lockPath: string,
  timeoutMs = CONFIG_LOCK_TIMEOUT_MS,
): Promise<() => Promise<void>> {
  const startedAt = Date.now();
  while (true) {
    const token = randomUUID();
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(
          JSON.stringify({
            pid: process.pid,
            token,
            createdAt: Date.now(),
          }),
          "utf8",
        );
      } finally {
        await handle.close();
      }
      let released = false;
      return async () => {
        if (released) {
          return;
        }
        released = true;
        try {
          const raw = await readFile(lockPath, "utf8");
          const parsed = JSON.parse(raw) as { token?: unknown };
          if (parsed.token !== token) {
            return;
          }
        } catch {
          return;
        }
        try {
          await unlink(lockPath);
        } catch {
          // Best-effort cleanup.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      let stale = false;
      try {
        const raw = await readFile(lockPath, "utf8");
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = null;
        }
        if (isRecord(parsed) && typeof parsed.pid === "number") {
          stale = !isProcessAlive(parsed.pid);
        } else {
          const info = await stat(lockPath);
          stale =
            Date.now() - info.mtimeMs >
            CONFIG_LOCK_MALFORMED_GRACE_MS;
        }
      } catch {
        continue;
      }
      if (stale) {
        try {
          await unlink(lockPath);
        } catch {
          // Another waiter may have removed it first.
        }
        continue;
      }
      if (Date.now() - startedAt > timeoutMs) {
        throw new Error(
          `Timed out waiting for the Ling config lock (${lockPath}). Try saving again.`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function mergeProviderLists(
  base: ProviderConfig[],
  current: ProviderConfig[],
  next: ProviderConfig[],
): ProviderConfig[] {
  const baseById = new Map(base.map((provider) => [provider.id, provider]));
  const currentById = new Map(
    current.map((provider) => [provider.id, provider]),
  );
  const nextById = new Map(next.map((provider) => [provider.id, provider]));
  const order: string[] = [];
  for (const provider of [...current, ...next, ...base]) {
    if (!order.includes(provider.id)) {
      order.push(provider.id);
    }
  }
  const merged: ProviderConfig[] = [];
  for (const id of order) {
    const baseProvider = baseById.get(id);
    const currentProvider = currentById.get(id);
    const nextProvider = nextById.get(id);
    const baseHash = providerFingerprint(baseProvider);
    const currentHash = providerFingerprint(currentProvider);
    const nextHash = providerFingerprint(nextProvider);
    if (nextHash === baseHash) {
      if (currentProvider) {
        merged.push(currentProvider);
      }
      continue;
    }
    if (currentHash !== baseHash) {
      throw new Error(
        `Provider ${id} was changed by another Ling window or CLI. Reload settings and retry.`,
      );
    }
    if (nextProvider) {
      merged.push(nextProvider);
    }
  }
  return merged;
}

function providerFingerprint(
  provider: ProviderConfig | undefined,
): string | undefined {
  if (!provider) {
    return undefined;
  }
  return createHash("sha256")
    .update(canonicalJson(provider))
    .digest("hex");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function normalizeConfig(
  record: Record<string, unknown>,
): LingConfig {
  const effort = normalizeEffort(record.effort);
  const globalContextWindow = intSetting(
    record.contextWindowTokens,
    1_000_000,
    1024,
    10_000_000,
  );
  const providers = normalizeProviders(record, effort, globalContextWindow);
  const usedProviderIds = new Set(providers.map((item) => item.id));
  let activeProviderId =
    typeof record.activeProviderId === "string"
      ? record.activeProviderId.trim()
      : "";
  let activeModelId =
    typeof record.activeModelId === "string"
      ? record.activeModelId.trim()
      : "";
  if (!usedProviderIds.has(activeProviderId)) {
    const containing = activeModelId
      ? providers.find((provider) =>
          provider.models.some((model) => model.id === activeModelId),
        )
      : undefined;
    activeProviderId = containing?.id ?? providers[0].id;
  }
  const selectedProvider =
    providers.find((provider) => provider.id === activeProviderId) ??
    providers[0];
  if (
    !activeModelId ||
    !selectedProvider.models.some((model) => model.id === activeModelId)
  ) {
    activeModelId = selectedProvider.models[0].id;
  }
  const selectedModel =
    selectedProvider.models.find(
      (model) => model.id === activeModelId,
    ) ?? selectedProvider.models[0];

  const source = record as LingConfig;
  return {
    ...source,
    version: 2,
    activeProviderId: selectedProvider.id,
    activeModelId: selectedModel.id,
    providers,
    apiKey: selectedProvider.apiKey,
    model: selectedModel.id,
    baseUrl: selectedProvider.baseUrl,
    api: selectedProvider.api,
    provider: selectedProvider.id,
    effort,
    maxSteps: source.maxSteps,
    maxParallelTools: source.maxParallelTools,
    commandTimeoutSeconds: source.commandTimeoutSeconds,
    approvalTimeoutSeconds: source.approvalTimeoutSeconds,
    contextWindowTokens: globalContextWindow,
    keepLastUserTurns: source.keepLastUserTurns,
    embeddingModel: source.embeddingModel,
    embeddingBaseUrl: source.embeddingBaseUrl,
    embeddingApiKey: source.embeddingApiKey,
    computerUseEnabled: source.computerUseEnabled,
    computerSessionTtlSeconds: source.computerSessionTtlSeconds,
    computerSessionIdleSeconds: source.computerSessionIdleSeconds,
    computerDeniedApps: source.computerDeniedApps,
    computerAuditEnabled: source.computerAuditEnabled,
    browserBridgePort: source.browserBridgePort,
  };
}

/** Flatten a v2 config record for the TUI /config editor. */
export function flattenConfigRecord(
  record: Record<string, unknown>,
): Record<string, unknown> {
  if (
    record.version !== 2 ||
    !Array.isArray(record.providers) ||
    record.providers.length === 0
  ) {
    return record;
  }
  const normalized = normalizeConfig(record);
  return {
    ...record,
    apiKey: normalized.apiKey,
    model: normalized.model,
    baseUrl: normalized.baseUrl,
    api: normalized.api,
    effort: normalized.effort,
    contextWindowTokens: normalized.contextWindowTokens,
  };
}

export function serializeConfigRecord(config: LingConfig): Record<string, unknown> {
  const normalized = normalizeConfig(config as Record<string, unknown>);
  const record: Record<string, unknown> = {
    version: 2,
    activeProviderId: normalized.activeProviderId,
    activeModelId: normalized.activeModelId,
    providers: (normalized.providers ?? []).map((provider) => ({
      id: provider.id,
      name: provider.name,
      api: provider.api,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      ...(provider.headers && Object.keys(provider.headers).length > 0
        ? { headers: provider.headers }
        : {}),
      models: provider.models.map((model) => ({
        id: model.id,
        ...(model.label ? { label: model.label } : {}),
        ...(model.contextWindowTokens !== undefined
          ? { contextWindowTokens: model.contextWindowTokens }
          : {}),
        ...(model.defaultEffort
          ? { defaultEffort: model.defaultEffort }
          : {}),
        ...(model.supportsVision !== undefined
          ? { supportsVision: model.supportsVision }
          : {}),
      })),
    })),
    effort: normalized.effort,
  };
  for (const key of [
    "maxSteps",
    "maxParallelTools",
    "commandTimeoutSeconds",
    "approvalTimeoutSeconds",
    "contextWindowTokens",
    "keepLastUserTurns",
    "embeddingModel",
    "embeddingBaseUrl",
    "embeddingApiKey",
    "computerUseEnabled",
    "computerSessionTtlSeconds",
    "computerSessionIdleSeconds",
    "computerDeniedApps",
    "computerAuditEnabled",
    "browserBridgePort",
  ] as const) {
    if (normalized[key] !== undefined) {
      record[key] = normalized[key];
    }
  }
  return record;
}

function normalizeProviders(
  record: Record<string, unknown>,
  effort: Effort,
  globalContextWindow: number,
): ProviderConfig[] {
  const rawProviders = Array.isArray(record.providers)
    ? record.providers
    : [];
  const usedIds = new Set<string>();
  const providers: ProviderConfig[] = [];
  for (let index = 0; index < rawProviders.length; index += 1) {
    const raw = rawProviders[index];
    if (!isRecord(raw)) {
      continue;
    }
    const api = normalizeApiProtocol(raw.api);
    let id = normalizeSlug(raw.id);
    if (!id) {
      id = normalizeSlug(raw.name) || `provider-${index + 1}`;
    }
    id = uniqueId(id, usedIds);
    const name = normalizeProviderName(raw.name, id);
    const baseUrl = normalizeBaseUrl(raw.baseUrl, api);
    const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
    const headers = normalizeHeaders(raw.headers);
    providers.push({
      id,
      name,
      api,
      baseUrl,
      apiKey,
      ...(headers ? { headers } : {}),
      models: normalizeModels(
        raw.models,
        api,
        globalContextWindow,
        effort,
        typeof record.model === "string" ? record.model : undefined,
      ),
    });
  }
  if (providers.length > 0) {
    return providers;
  }
  return [legacyProvider(record, effort, globalContextWindow)];
}

function legacyProvider(
  record: Record<string, unknown>,
  effort: Effort,
  globalContextWindow: number,
): ProviderConfig {
  const api = normalizeApiProtocol(record.api);
  const baseUrl = normalizeBaseUrl(record.baseUrl, api);
  const host = hostnameOf(baseUrl);
  const legacyProviderId =
    typeof record.provider === "string" ? record.provider.trim() : "";
  const id =
    normalizeSlug(legacyProviderId) ||
    (host === "deepseek.com" || host.endsWith(".deepseek.com")
      ? "deepseek"
      : host === "api.openai.com"
        ? "openai"
        : "default");
  const model =
    typeof record.model === "string" && record.model.trim()
      ? record.model.trim()
      : API_PROTOCOL_DEFAULTS[api].model;
  const contextWindowTokens = intSetting(
    record.contextWindowTokens,
    globalContextWindow,
    1024,
    10_000_000,
  );
  const apiKey = typeof record.apiKey === "string" ? record.apiKey.trim() : "";
  const headers = normalizeHeaders(record.headers);
  return {
    id,
    name: normalizeProviderName(undefined, id),
    api,
    baseUrl,
    apiKey,
    ...(headers ? { headers } : {}),
    models: [
      {
        id: model,
        label: defaultModelLabel(model),
        contextWindowTokens,
        defaultEffort: effort,
      },
    ],
  };
}

function normalizeModels(
  value: unknown,
  api: ApiProtocol,
  globalContextWindow: number,
  effort: Effort,
  legacyModel: string | undefined,
): ProviderModelConfig[] {
  const rawModels = Array.isArray(value) ? value : [];
  const usedIds = new Set<string>();
  const models: ProviderModelConfig[] = [];
  for (const raw of rawModels) {
    if (!isRecord(raw)) {
      continue;
    }
    const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!rawId) {
      continue;
    }
    const id = uniqueId(rawId, usedIds);
    const label =
      typeof raw.label === "string" && raw.label.trim()
        ? raw.label.trim()
        : defaultModelLabel(id);
    const contextWindowTokens = optionalIntSetting(
      raw.contextWindowTokens,
      1024,
      10_000_000,
    );
    const defaultEffort = optionalEffort(raw.defaultEffort);
    const supportsVision =
      typeof raw.supportsVision === "boolean"
        ? raw.supportsVision
        : undefined;
    models.push({
      id,
      label,
      ...(contextWindowTokens !== undefined
        ? { contextWindowTokens }
        : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
      ...(supportsVision !== undefined ? { supportsVision } : {}),
    });
  }
  if (models.length > 0) {
    return models;
  }
  const model = legacyModel?.trim() || API_PROTOCOL_DEFAULTS[api].model;
  return [
    {
      id: model,
      label: defaultModelLabel(model),
      contextWindowTokens: globalContextWindow,
      defaultEffort: effort,
    },
  ];
}

export function modelCatalog(config: LingConfig): ModelSelection[] {
  const normalized = normalizeConfig(config);
  const selections: ModelSelection[] = [];
  for (const provider of normalized.providers ?? []) {
    for (const model of provider.models) {
      selections.push(
        selectionFor(
          normalized,
          provider,
          model,
          {},
        ),
      );
    }
  }
  return selections;
}

export function findModelSelection(
  config: LingConfig,
  compositeId: string,
): ModelSelection | undefined {
  return modelCatalog(config).find(
    (selection) => selection.compositeId === compositeId,
  );
}

export function resolveModelSelection(
  config: LingConfig,
  overrides: SelectionOverrides = {},
): ModelSelection {
  const normalized = normalizeConfig(config);
  const providers = normalized.providers ?? [];
  const requestedModel = overrides.model?.trim() ?? "";
  let providerId = overrides.provider?.trim() ?? "";
  let modelOverride = requestedModel;
  if (!providerId && requestedModel.includes("/")) {
    const slash = requestedModel.indexOf("/");
    const prefix = requestedModel.slice(0, slash);
    const rest = requestedModel.slice(slash + 1);
    if (
      prefix &&
      rest &&
      providers.some((provider) => provider.id === prefix)
    ) {
      providerId = prefix;
      modelOverride = rest;
    }
  }
  if (providerId && !providers.some((provider) => provider.id === providerId)) {
    throw new Error(
      `Unknown provider: ${providerId}. Available: ${providers
        .map((provider) => provider.id)
        .join(", ")}.`,
    );
  }
  const provider =
    providers.find((item) => item.id === providerId) ??
    providers.find((item) => item.id === normalized.activeProviderId) ??
    providers[0];
  let model: ProviderModelConfig | undefined;
  if (modelOverride) {
    model = provider.models.find((item) => item.id === modelOverride);
    if (!model) {
      // Allow --model to target a model not pre-registered in config.
      model = { id: modelOverride };
    }
  } else if (
    !providerId ||
    provider.id === normalized.activeProviderId
  ) {
    model = provider.models.find(
      (item) => item.id === normalized.activeModelId,
    );
  }
  model ??= provider.models[0];
  return selectionFor(normalized, provider, model, overrides);
}

function selectionFor(
  config: LingConfig,
  provider: ProviderConfig,
  model: ProviderModelConfig,
  overrides: SelectionOverrides,
): ModelSelection {
  const api = overrides.api ?? provider.api;
  const baseUrl = (
    overrides.baseUrl?.trim() ||
    provider.baseUrl ||
    API_PROTOCOL_DEFAULTS[api].baseUrl
  ).replace(/\/+$/, "");
  const contextWindowTokens =
    overrides.contextWindowTokens ??
    model.contextWindowTokens ??
    config.contextWindowTokens ??
    1_000_000;
  const effort = overrides.effortExplicit
    ? (overrides.effort ?? normalizeEffort(config.effort))
    : (model.defaultEffort ??
      overrides.effort ??
      normalizeEffort(config.effort));
  return {
    providerId: provider.id,
    providerName: provider.name,
    modelId: model.id,
    modelLabel: model.label ?? defaultModelLabel(model.id),
    api,
    baseUrl,
    apiKey: provider.apiKey,
    ...(provider.headers ? { headers: provider.headers } : {}),
    contextWindowTokens,
    ...(model.supportsVision !== undefined
      ? { supportsVision: model.supportsVision }
      : {}),
    effort,
    compositeId: `${provider.id}/${model.id}`,
  };
}

export function requireApiKey(
  config: LingConfig,
  selection?: ModelSelection,
): string {
  const key = selection
    ? selection.apiKey.trim()
    : (normalizeConfig(config).apiKey ?? "").trim();
  if (!key) {
    const providerId =
      selection?.providerId ?? normalizeConfig(config).activeProviderId;
    throw new Error(
      `Ling has no API key for provider ${
        providerId ?? "default"
      }. Set it in VS Code or in ${defaultConfigPath()}.`,
    );
  }
  return key;
}

function setIf(
  env: NodeJS.ProcessEnv,
  name: string,
  value: string | number | undefined | null,
): void {
  if (value === undefined || value === null) {
    return;
  }
  const text = String(value).trim();
  if (text) {
    env[name] = text;
  }
}

function findSkillsRoot(): string | undefined {
  const candidates = [
    path.join(repoRoot, ".agents", "skills"),
    path.join(packageRoot, "skills"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function findOrcaSkillsRoot(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const cliCommand = sourceEnv.ORCA_CLI_COMMAND?.trim();
  if (!cliCommand) {
    return undefined;
  }
  const starts = new Set<string>();
  const addStart = (value: string): void => {
    try {
      starts.add(path.resolve(value));
    } catch {
      // Ignore malformed paths from the host environment.
    }
  };
  addStart(cliCommand);
  try {
    addStart(fs.realpathSync(cliCommand));
  } catch {
    // The command may be a name rather than an existing path.
  }
  for (const start of starts) {
    let current = path.dirname(start);
    for (let depth = 0; depth < 6; depth += 1) {
      for (const relative of [
        ["native-chat-visuals", "skills"],
        ["Resources", "native-chat-visuals", "skills"],
        ["resources", "native-chat-visuals", "skills"],
      ]) {
        const candidate = path.join(current, ...relative);
        if (
          fs.existsSync(
            path.join(candidate, "orca-chat-visuals", "SKILL.md"),
          )
        ) {
          return candidate;
        }
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }
  return undefined;
}

function resolveOrcaChatScratchDir(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const userData = sourceEnv.ORCA_USER_DATA_PATH?.trim();
  const sessionId = sourceEnv.ORCA_AGENT_SESSION_ID?.trim();
  let target: string | undefined;
  if (userData && sessionId) {
    const digest = createHash("sha256")
      .update(sessionId, "utf8")
      .digest("hex")
      .slice(0, 32);
    target = path.join(path.resolve(userData), "chat-scratch", digest);
  } else {
    const explicit = sourceEnv.ORCA_CHAT_SCRATCH_DIR?.trim();
    if (explicit && path.isAbsolute(explicit)) {
      target = path.resolve(explicit);
    }
  }
  if (!target) {
    return undefined;
  }
  try {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    if (!fs.statSync(target).isDirectory()) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return target;
}

export function buildSidecarEnv(
  config: LingConfig,
  options: CliOptions,
  surface: "tui" | "acp" | "orca" = "tui",
): NodeJS.ProcessEnv {
  const normalized = normalizeConfig(config);
  const selection = resolveModelSelection(normalized, {
    provider: options.provider,
    model: options.model,
    baseUrl: options.baseUrl,
    api: options.api,
    effort: options.effort,
    effortExplicit: true,
  });
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of CLEARED_ENV) {
    delete env[name];
  }
  env.LING_SURFACE = surface;

  if (selection.apiKey) {
    env.LING_API_KEY = selection.apiKey;
  }
  setIf(env, "LING_PROVIDER", selection.providerId);
  setIf(env, "LING_MODEL", selection.modelId);
  setIf(env, "LING_API_BASE_URL", selection.baseUrl);
  setIf(env, "LING_API_PROTOCOL", selection.api);
  if (selection.headers && Object.keys(selection.headers).length > 0) {
    env.LING_API_HEADERS = JSON.stringify(selection.headers);
  }
  setIf(
    env,
    "LING_CONTEXT_WINDOW_TOKENS",
    selection.contextWindowTokens,
  );
  if (selection.supportsVision !== undefined) {
    env.LING_SUPPORTS_VISION = selection.supportsVision ? "1" : "0";
  }
  setIf(env, "LING_MAX_STEPS", normalized.maxSteps);
  setIf(env, "LING_MAX_PARALLEL_TOOLS", normalized.maxParallelTools);
  setIf(
    env,
    "LING_COMMAND_TIMEOUT_SECONDS",
    normalized.commandTimeoutSeconds,
  );
  setIf(
    env,
    "LING_APPROVAL_TIMEOUT_SECONDS",
    normalized.approvalTimeoutSeconds,
  );
  setIf(env, "LING_KEEP_LAST_USER_TURNS", normalized.keepLastUserTurns);
  setIf(env, "LING_BROWSER_BRIDGE_PORT", normalized.browserBridgePort);
  setIf(env, "LING_EMBEDDING_MODEL", normalized.embeddingModel);
  setIf(env, "LING_EMBEDDING_BASE_URL", normalized.embeddingBaseUrl);
  setIf(env, "LING_EMBEDDING_API_KEY", normalized.embeddingApiKey);
  if (normalized.computerUseEnabled !== undefined) {
    env.LING_COMPUTER_ENABLED = normalized.computerUseEnabled ? "1" : "0";
  }
  setIf(
    env,
    "LING_COMPUTER_SESSION_TTL_SECONDS",
    normalized.computerSessionTtlSeconds,
  );
  setIf(
    env,
    "LING_COMPUTER_SESSION_IDLE_SECONDS",
    normalized.computerSessionIdleSeconds,
  );
  setIf(
    env,
    "LING_COMPUTER_DENIED_APPS",
    normalized.computerDeniedApps,
  );
  if (normalized.computerAuditEnabled !== undefined) {
    env.LING_COMPUTER_AUDIT_ENABLED = normalized.computerAuditEnabled
      ? "1"
      : "0";
  }
  if (options.storageRoot) {
    env.LING_STORAGE_ROOT = path.resolve(options.storageRoot);
  }
  const skillsRoot = findSkillsRoot();
  if (skillsRoot) {
    env.LING_SKILLS_ROOT = skillsRoot;
  }
  if (surface === "orca") {
    const orcaSkillsRoot = findOrcaSkillsRoot(process.env);
    if (orcaSkillsRoot) {
      env.LING_ORCA_SKILLS_ROOT = orcaSkillsRoot;
    }
    const orcaScratchDir = resolveOrcaChatScratchDir(process.env);
    if (orcaScratchDir) {
      env.ORCA_CHAT_SCRATCH_DIR = orcaScratchDir;
    }
  }
  env.PYTHONIOENCODING = "utf-8";
  env.PYTHONUTF8 = "1";
  env.PYTHONUNBUFFERED = "1";
  return env;
}

function exists(filePath: string): boolean {
  try {
    fs.accessSync(filePath);
    return true;
  } catch {
    return false;
  }
}

export function resolveSidecar(options: CliOptions): SidecarLaunch {
  const explicit = process.env.LING_SIDECAR_PATH?.trim();
  if (explicit) {
    return {
      kind: "exe",
      command: explicit,
      args: [],
      cwd: path.dirname(explicit),
    };
  }

  const exeName =
    process.platform === "win32" ? "ling-sidecar.exe" : "ling-sidecar";
  const vendor = path.join(
    packageRoot,
    "vendor",
    `${process.platform}-${process.arch}`,
    exeName,
  );
  if (exists(vendor)) {
    return {
      kind: "exe",
      command: vendor,
      args: [],
      cwd: path.dirname(vendor),
    };
  }

  const candidates = [
    path.join(repoRoot, "ling"),
    path.join(process.cwd(), "ling"),
  ];
  const lingRoot = candidates.find((candidate) =>
    exists(path.join(candidate, "ling_rpc", "__main__.py")),
  );
  if (!lingRoot) {
    throw new Error(
      "Cannot find the Ling sidecar. Set LING_SIDECAR_PATH to a built " +
        "ling-sidecar executable, or run from a Ling source checkout.",
    );
  }
  const defaultPython = process.platform === "win32" ? "python" : "python3";
  const python =
    options.python ??
    process.env.LING_PYTHON_PATH?.trim() ??
    defaultPython;
  return {
    kind: "python",
    command: python,
    args: ["-m", "ling_rpc"],
    cwd: lingRoot,
  };
}

function normalizeSlug(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[._-]+$/, "");
}

function uniqueId(base: string, used: Set<string>): string {
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function normalizeProviderName(value: unknown, id: string): string {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  const names: Record<string, string> = {
    deepseek: "DeepSeek",
    sub2api: "Sub2API",
    openai: "OpenAI",
    anthropic: "Anthropic",
    default: "Default",
  };
  return names[id] ?? id;
}

function defaultModelLabel(id: string): string {
  if (id === "deepseek-flash") {
    return "DeepSeek Flash";
  }
  return id;
}

function normalizeBaseUrl(value: unknown, api: ApiProtocol): string {
  const text =
    typeof value === "string" && value.trim()
      ? value.trim()
      : API_PROTOCOL_DEFAULTS[api].baseUrl;
  return text.replace(/\/+$/, "");
}

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const RESERVED_API_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "proxy-authorization",
]);

/** Validate custom provider headers against the shared adapter contract. */
export function validateApiHeaders(
  headers: Record<string, string> | undefined,
): string | null {
  if (!headers) {
    return null;
  }
  const entries = Object.entries(headers);
  if (entries.length > 32) {
    return "headers must contain at most 32 entries";
  }
  for (const [rawKey, rawValue] of entries) {
    if (typeof rawKey !== "string" || typeof rawValue !== "string") {
      return "header names and values must be strings";
    }
    if (/[\u0000-\u001f\u007f]/.test(rawKey)) {
      return `invalid header name: ${JSON.stringify(rawKey)}`;
    }
    if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(rawValue)) {
      return `invalid header value for ${rawKey.trim()}`;
    }
    const key = rawKey.trim();
    const value = rawValue.trim();
    if (!key && !value) {
      continue;
    }
    if (!key || !value) {
      return "header name and value must not be empty";
    }
    if (key.length > 128 || !HEADER_NAME_PATTERN.test(key)) {
      return `invalid header name: ${JSON.stringify(key)}`;
    }
    if (RESERVED_API_HEADERS.has(key.toLowerCase())) {
      return `header ${JSON.stringify(key)} is reserved for adapter authentication`;
    }
    if (value.length > 4096) {
      return `header ${JSON.stringify(key)} value is too long`;
    }
  }
  return null;
}

function normalizeHeaders(
  value: unknown,
): Record<string, string> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (
    Object.values(value).some((item) => typeof item !== "string")
  ) {
    throw new Error("header names and values must be strings");
  }
  const error = validateApiHeaders(value as Record<string, string>);
  if (error) {
    throw new Error(error);
  }
  const entries: Array<[string, string]> = [];
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = rawKey.trim();
    const text = (rawValue as string).trim();
    if (key && text) {
      entries.push([key, text]);
    }
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function hostnameOf(value: string): string {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function normalizeApiProtocol(value: unknown): ApiProtocol {
  return value === "openai-completions" ||
    value === "openai-responses" ||
    value === "anthropic-messages"
    ? value
    : "openai-completions";
}

function normalizeEffort(value: unknown): Effort {
  return value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
    ? value
    : "high";
}

function optionalEffort(value: unknown): Effort | undefined {
  return value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
    ? value
    : undefined;
}

function intSetting(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : fallback;
}

function optionalIntSetting(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
