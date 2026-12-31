import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  API_PROTOCOL_DEFAULTS,
  DEFAULT_API_PROTOCOL,
  isApiProtocol,
  type ApiProtocol,
} from "../../shared/apiProtocol";
import type { EffortLevel } from "../../shared/uiTypes";

export interface ProviderModelSettings {
  id: string;
  label?: string;
  contextWindowTokens?: number;
  defaultEffort?: EffortLevel;
  supportsVision?: boolean;
}

export interface ProviderSettings {
  id: string;
  name: string;
  api: ApiProtocol;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  models: ProviderModelSettings[];
}

export interface LingSettings {
  version: 2;
  activeProviderId: string;
  activeModelId: string;
  providers: ProviderSettings[];
  // Derived from the active provider/model for compatibility with existing
  // extension code and the settings view.
  apiKey: string;
  model: string;
  baseUrl: string;
  api: ApiProtocol;
  effort: EffortLevel;
  maxSteps: number;
  maxParallelTools: number;
  commandTimeoutSeconds: number;
  approvalTimeoutSeconds: number;
  contextWindowTokens: number;
  keepLastUserTurns: number;
  embeddingModel: string;
  embeddingBaseUrl: string;
  embeddingApiKey: string;
  computerUseEnabled: boolean;
  computerSessionTtlSeconds: number;
  computerSessionIdleSeconds: number;
  computerDeniedApps: string;
  computerAuditEnabled: boolean;
}

export interface MigrationResult {
  settings: LingSettings;
  migrated: boolean;
  source?: "LING_API_KEY" | "DEEPSEEK_API_KEY" | "OPENAI_API_KEY";
}

export interface FileMigrationResult {
  settings: LingSettings;
  migrated: boolean;
  sources: string[];
  diagnostics: string[];
}

export const DEFAULT_EMBEDDING_BASE_URL =
  "https://dashscope.aliyuncs.com/compatible-mode/v1";

function defaultProvider(): ProviderSettings {
  return {
    id: "deepseek",
    name: "DeepSeek",
    api: DEFAULT_API_PROTOCOL,
    baseUrl: API_PROTOCOL_DEFAULTS[DEFAULT_API_PROTOCOL].baseUrl,
    apiKey: "",
    models: [
      {
        id: "deepseek-flash",
        label: "DeepSeek Flash",
        contextWindowTokens: 1_000_000,
        defaultEffort: "high",
      },
    ],
  };
}

export const DEFAULT_SETTINGS: LingSettings = {
  version: 2,
  activeProviderId: "deepseek",
  activeModelId: "deepseek-flash",
  providers: [defaultProvider()],
  apiKey: "",
  model: "deepseek-flash",
  baseUrl: "https://api.deepseek.com/v1",
  api: DEFAULT_API_PROTOCOL,
  effort: "high",
  maxSteps: 50,
  maxParallelTools: 4,
  commandTimeoutSeconds: 3600,
  approvalTimeoutSeconds: 120,
  contextWindowTokens: 1_000_000,
  keepLastUserTurns: 5,
  embeddingModel: "text-embedding-v4",
  embeddingBaseUrl: DEFAULT_EMBEDDING_BASE_URL,
  embeddingApiKey: "",
  computerUseEnabled: true,
  computerSessionTtlSeconds: 600,
  computerSessionIdleSeconds: 90,
  computerDeniedApps: "",
  computerAuditEnabled: true,
};

const KEY_ENV_VARS = [
  "LING_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENAI_API_KEY",
] as const;

export function settingsPath(): string {
  if (process.platform === "win32") {
    const base =
      process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
    return join(base, "Ling", "config.json");
  }
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "ling-agent", "config.json");
}

export function legacySettingsPaths(): string[] {
  if (process.platform === "win32") {
    return [];
  }
  if (process.platform === "darwin") {
    return [
      join(
        homedir(),
        "Library",
        "Application Support",
        "Ling",
        "config.json",
      ),
    ];
  }
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return [join(base, "ling", "config.json")];
}

export function activeProvider(
  settings: LingSettings,
): ProviderSettings {
  return (
    settings.providers.find(
      (provider) => provider.id === settings.activeProviderId,
    ) ?? settings.providers[0]
  );
}

export function activeModel(
  settings: LingSettings,
): ProviderModelSettings {
  const provider = activeProvider(settings);
  return (
    provider.models.find(
      (model) => model.id === settings.activeModelId,
    ) ?? provider.models[0]
  );
}

export async function readSettings(
  filePath = settingsPath(),
): Promise<LingSettings> {
  const raw = await readSettingsRaw(filePath);
  if (raw === undefined) {
    return normalizeSettings(DEFAULT_SETTINGS);
  }
  try {
    return normalizeSettings(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid Ling settings at ${filePath}: ${detail}`);
  }
}

export async function writeSettings(
  settings: LingSettings,
  filePath = settingsPath(),
): Promise<void> {
  const normalized = normalizeSettings(settings);
  await mkdir(dirname(filePath), { recursive: true });
  const release = await acquireConfigLock(`${filePath}.lock`);
  try {
    await writeSettingsRecord(
      serializeSettings(normalized),
      filePath,
    );
  } finally {
    await release();
  }
}

/**
 * Merge provider changes against the snapshot the caller edited under the
 * config lock. Untouched providers keep concurrent edits from other writers;
 * a provider changed by both sides is rejected with a retryable conflict.
 */
export async function writeSettingsWithMerge(
  next: LingSettings,
  base: LingSettings,
  filePath = settingsPath(),
): Promise<LingSettings> {
  const normalizedNext = normalizeSettings(next);
  const normalizedBase = normalizeSettings(base);
  await mkdir(dirname(filePath), { recursive: true });
  const release = await acquireConfigLock(`${filePath}.lock`);
  try {
    const rawCurrent = await readSettingsRaw(filePath);
    const current =
      rawCurrent === undefined
        ? normalizedBase
        : normalizeSettings(rawCurrent);
    const providers = mergeProviderLists(
      normalizedBase.providers,
      current.providers,
      normalizedNext.providers,
    );
    const merged = normalizeSettings({
      ...normalizedNext,
      providers,
      activeProviderId: normalizedNext.activeProviderId,
      activeModelId: normalizedNext.activeModelId,
    });
    await writeSettingsRecord(serializeSettings(merged), filePath);
    return merged;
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
  base: ProviderSettings[],
  current: ProviderSettings[],
  next: ProviderSettings[],
): ProviderSettings[] {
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
  const merged: ProviderSettings[] = [];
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
  provider: ProviderSettings | undefined,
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

/**
 * Upgrade a v1 config or merge VS Code's legacy config into the shared
 * canonical file. Legacy files are renamed after a successful write so the
 * merge runs only once.
 */
export async function migrateSettingsFiles(
  primaryPath = settingsPath(),
  legacyPaths = legacySettingsPaths(),
): Promise<FileMigrationResult> {
  const diagnostics: string[] = [];
  const sources: string[] = [];
  await mkdir(dirname(primaryPath), { recursive: true });
  const release = await acquireConfigLock(`${primaryPath}.lock`);
  try {
    const primaryRaw = await readSettingsRaw(primaryPath, diagnostics);
    let merged = normalizeSettings(primaryRaw ?? DEFAULT_SETTINGS);
    let changed =
      primaryRaw !== undefined &&
      (!isRecord(primaryRaw) ||
        primaryRaw.version !== 2 ||
        !Array.isArray(primaryRaw.providers));
    const hadPrimary = primaryRaw !== undefined;

    for (const legacyPath of legacyPaths) {
      if (legacyPath === primaryPath) {
        continue;
      }
      const legacyRaw = await readSettingsRaw(legacyPath, diagnostics);
      if (legacyRaw === undefined) {
        continue;
      }
      const legacy = normalizeSettings(legacyRaw);
      sources.push(legacyPath);
      if (!hadPrimary && !changed) {
        merged = legacy;
        changed = true;
      } else {
        merged = mergeProviders(merged, legacy);
        changed = true;
      }
    }

    let wrote = false;
    if (changed || sources.length > 0) {
      if (primaryRaw !== undefined) {
        const backupPath = `${primaryPath}.bak-${Date.now()}`;
        try {
          await copyFile(primaryPath, backupPath);
          await chmod(backupPath, 0o600);
        } catch (error) {
          diagnostics.push(
            `Unable to back up config ${primaryPath}: ${formatCause(error)}`,
          );
        }
      }
      try {
        await writeSettingsRecord(
          serializeSettings(merged),
          primaryPath,
        );
        wrote = true;
      } catch (error) {
        diagnostics.push(
          `Unable to write migrated config ${primaryPath}: ${formatCause(
            error,
          )}`,
        );
      }
    }
    if (wrote) {
      for (const legacyPath of sources) {
        try {
          await rename(legacyPath, `${legacyPath}.migrated`);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            try {
              await rename(
                legacyPath,
                `${legacyPath}.migrated-${Date.now()}`,
              );
            } catch (renameError) {
              diagnostics.push(
                `Unable to archive legacy config ${legacyPath}: ${formatCause(
                  renameError,
                )}`,
              );
            }
          }
        }
      }
    }

    return {
      settings: merged,
      migrated: changed || sources.length > 0,
      sources,
      diagnostics,
    };
  } finally {
    await release();
  }
}

export function migrateApiKey(
  settings: LingSettings,
  env: NodeJS.ProcessEnv = process.env,
): MigrationResult {
  const provider = activeProvider(settings);
  if (provider.apiKey) {
    return { settings, migrated: false };
  }

  for (const source of KEY_ENV_VARS) {
    const value = env[source]?.trim();
    if (value) {
      const providers = settings.providers.map((item) =>
        item.id === provider.id ? { ...item, apiKey: value } : item,
      );
      return {
        settings: normalizeSettings({ ...settings, providers }),
        migrated: true,
        source,
      };
    }
  }

  return { settings, migrated: false };
}

export function normalizeSettings(value: unknown): LingSettings {
  const record = isRecord(value) ? value : {};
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

  const embeddingModel =
    typeof record.embeddingModel === "string" &&
    record.embeddingModel.trim()
      ? record.embeddingModel.trim()
      : DEFAULT_SETTINGS.embeddingModel;
  const embeddingBaseUrl = (
    typeof record.embeddingBaseUrl === "string" &&
    record.embeddingBaseUrl.trim()
      ? record.embeddingBaseUrl.trim()
      : DEFAULT_EMBEDDING_BASE_URL
  ).replace(/\/+$/, "");
  const embeddingApiKey =
    typeof record.embeddingApiKey === "string"
      ? record.embeddingApiKey.trim()
      : "";

  return {
    version: 2,
    activeProviderId: selectedProvider.id,
    activeModelId: selectedModel.id,
    providers,
    apiKey: selectedProvider.apiKey,
    model: selectedModel.id,
    baseUrl: selectedProvider.baseUrl,
    api: selectedProvider.api,
    effort,
    maxSteps: intSetting(record.maxSteps, 50, 1, 100),
    maxParallelTools: intSetting(record.maxParallelTools, 4, 1, 16),
    commandTimeoutSeconds: numberSetting(
      record.commandTimeoutSeconds,
      3600,
      1,
      3600,
    ),
    approvalTimeoutSeconds: numberSetting(
      record.approvalTimeoutSeconds,
      120,
      1,
      3600,
    ),
    contextWindowTokens: globalContextWindow,
    keepLastUserTurns: intSetting(
      record.keepLastUserTurns,
      5,
      0,
      50,
    ),
    embeddingModel,
    embeddingBaseUrl,
    embeddingApiKey,
    computerUseEnabled: boolSetting(record.computerUseEnabled, true),
    computerSessionTtlSeconds: intSetting(
      record.computerSessionTtlSeconds,
      600,
      30,
      3600,
    ),
    computerSessionIdleSeconds: intSetting(
      record.computerSessionIdleSeconds,
      90,
      10,
      3600,
    ),
    computerDeniedApps:
      typeof record.computerDeniedApps === "string"
        ? record.computerDeniedApps.trim()
        : "",
    computerAuditEnabled: boolSetting(record.computerAuditEnabled, true),
  };
}

function normalizeProviders(
  record: Record<string, unknown>,
  effort: EffortLevel,
  globalContextWindow: number,
): ProviderSettings[] {
  const rawProviders = Array.isArray(record.providers)
    ? record.providers
    : [];
  const usedIds = new Set<string>();
  const providers: ProviderSettings[] = [];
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
    const models = normalizeModels(
      raw.models,
      api,
      globalContextWindow,
      effort,
      typeof record.model === "string" ? record.model : undefined,
    );
    providers.push({
      id,
      name,
      api,
      baseUrl,
      apiKey,
      ...(headers ? { headers } : {}),
      models,
    });
  }
  if (providers.length > 0) {
    return providers;
  }
  return [legacyProvider(record, effort, globalContextWindow)];
}

function legacyProvider(
  record: Record<string, unknown>,
  effort: EffortLevel,
  globalContextWindow: number,
): ProviderSettings {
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
  effort: EffortLevel,
  legacyModel: string | undefined,
): ProviderModelSettings[] {
  const rawModels = Array.isArray(value) ? value : [];
  const usedIds = new Set<string>();
  const models: ProviderModelSettings[] = [];
  for (let index = 0; index < rawModels.length; index += 1) {
    const raw = rawModels[index];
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
  const model =
    legacyModel?.trim() || API_PROTOCOL_DEFAULTS[api].model;
  return [
    {
      id: model,
      label: defaultModelLabel(model),
      contextWindowTokens: globalContextWindow,
      defaultEffort: effort,
    },
  ];
}

function mergeProviders(
  primary: LingSettings,
  legacy: LingSettings,
): LingSettings {
  const providers = primary.providers.map((provider) => ({
    ...provider,
    models: provider.models.map((model) => ({ ...model })),
  }));
  const usedIds = new Set(providers.map((provider) => provider.id));
  for (const incoming of legacy.providers) {
    const sameEndpoint = providers.find(
      (provider) =>
        provider.api === incoming.api &&
        provider.baseUrl === incoming.baseUrl &&
        (!provider.apiKey ||
          !incoming.apiKey ||
          provider.apiKey === incoming.apiKey),
    );
    const byId = providers.find(
      (provider) => provider.id === incoming.id,
    );
    if (sameEndpoint) {
      const modelIds = new Set(sameEndpoint.models.map((model) => model.id));
      for (const model of incoming.models) {
        if (!modelIds.has(model.id)) {
          sameEndpoint.models.push({ ...model });
        }
      }
      if (!sameEndpoint.apiKey && incoming.apiKey) {
        sameEndpoint.apiKey = incoming.apiKey;
      }
      continue;
    }
    if (byId) {
      const nextId = uniqueId(`${incoming.id}-legacy`, usedIds);
      providers.push({
        ...incoming,
        id: nextId,
        models: incoming.models.map((model) => ({ ...model })),
      });
      continue;
    }
    usedIds.add(incoming.id);
    providers.push({
      ...incoming,
      models: incoming.models.map((model) => ({ ...model })),
    });
  }
  const activeProviderId = providers.some(
    (provider) => provider.id === primary.activeProviderId,
  )
    ? primary.activeProviderId
    : providers[0].id;
  const activeProviderRecord =
    providers.find((provider) => provider.id === activeProviderId) ??
    providers[0];
  const activeModelId = activeProviderRecord.models.some(
    (model) => model.id === primary.activeModelId,
  )
    ? primary.activeModelId
    : activeProviderRecord.models[0].id;
  return normalizeSettings({
    ...primary,
    providers,
    activeProviderId,
    activeModelId,
  });
}

function serializeSettings(
  settings: LingSettings,
): Record<string, unknown> {
  return {
    version: 2,
    activeProviderId: settings.activeProviderId,
    activeModelId: settings.activeModelId,
    providers: settings.providers.map((provider) => ({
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
    effort: settings.effort,
    maxSteps: settings.maxSteps,
    maxParallelTools: settings.maxParallelTools,
    commandTimeoutSeconds: settings.commandTimeoutSeconds,
    approvalTimeoutSeconds: settings.approvalTimeoutSeconds,
    contextWindowTokens: settings.contextWindowTokens,
    keepLastUserTurns: settings.keepLastUserTurns,
    embeddingModel: settings.embeddingModel,
    embeddingBaseUrl: settings.embeddingBaseUrl,
    embeddingApiKey: settings.embeddingApiKey,
    computerUseEnabled: settings.computerUseEnabled,
    computerSessionTtlSeconds: settings.computerSessionTtlSeconds,
    computerSessionIdleSeconds: settings.computerSessionIdleSeconds,
    computerDeniedApps: settings.computerDeniedApps,
    computerAuditEnabled: settings.computerAuditEnabled,
  };
}

async function readSettingsRaw(
  filePath: string,
  diagnostics?: string[],
): Promise<unknown> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    diagnostics?.push(
      `Unable to read ${filePath}: ${formatCause(error)}`,
    );
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const message = `Invalid Ling settings at ${filePath}: ${detail}`;
    if (diagnostics) {
      diagnostics.push(message);
      return undefined;
    }
    throw new Error(message);
  }
}

async function writeSettingsRecord(
  record: Record<string, unknown>,
  filePath: string,
): Promise<void> {
  const data = `${JSON.stringify(record, null, 2)}\n`;
  await mkdir(dirname(filePath), { recursive: true });

  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, data, { encoding: "utf8", mode: 0o600 });

  try {
    await rename(tempPath, filePath);
  } catch {
    await writeFile(filePath, data, { encoding: "utf8", mode: 0o600 });
    try {
      await unlink(tempPath);
    } catch {
      // Best-effort cleanup of the temporary file.
    }
  }

  try {
    await chmod(filePath, 0o600);
  } catch {
    // Windows does not map POSIX modes directly.
  }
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
  return isApiProtocol(value) ? value : DEFAULT_API_PROTOCOL;
}

function normalizeEffort(value: unknown): EffortLevel {
  return value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
    ? value
    : "high";
}

function optionalEffort(value: unknown): EffortLevel | undefined {
  return value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
    ? value
    : undefined;
}

function boolSetting(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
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

function numberSetting(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
    ? value
    : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatCause(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
