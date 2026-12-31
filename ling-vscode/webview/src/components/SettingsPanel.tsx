import { useEffect, useState, type FormEvent } from "react";
import {
  API_PROTOCOL_DEFAULTS,
  API_PROTOCOL_OPTIONS,
  DEFAULT_API_PROTOCOL,
  type ApiProtocol,
  type DiffView,
  type EffortLevel,
  type IndexStatus,
  type MemoryScope,
  type McpServerStatus,
  type ProviderView,
  type SettingsView,
} from "../types";
import {
  EyeIcon,
  EyeOffIcon,
  RefreshIcon,
} from "./icons";

interface SettingsInput {
  activeProviderId: string;
  activeModelId: string;
  providers: ProviderView[];
  apiKey: string;
  model: string;
  baseUrl: string;
  api: ApiProtocol;
  effort: EffortLevel;
  diffView: DiffView;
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

function headersDraftText(
  headers: Record<string, string> | undefined,
): string {
  return headers && Object.keys(headers).length > 0
    ? JSON.stringify(headers)
    : "";
}

function parseHeadersDraft(text: string): {
  valid: boolean;
  headers?: Record<string, string>;
} {
  const trimmed = text.trim();
  if (!trimmed) {
    return { valid: true };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { valid: false };
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    return { valid: false };
  }
  const entries: Array<[string, string]> = [];
  const rawEntries = Object.entries(parsed);
  if (rawEntries.length > 32) {
    return { valid: false };
  }
  for (const [rawKey, rawValue] of rawEntries) {
    if (
      typeof rawValue !== "string" ||
      !rawKey.trim() ||
      !rawValue.trim() ||
      /[\u0000-\u001f\u007f]/.test(rawKey) ||
      /[\u0000-\u0008\u000a-\u001f\u007f]/.test(rawValue)
    ) {
      return { valid: false };
    }
    const key = rawKey.trim();
    const value = rawValue.trim();
    if (
      key.length > 128 ||
      !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key) ||
      [
        "authorization",
        "x-api-key",
        "api-key",
        "proxy-authorization",
      ].includes(key.toLowerCase()) ||
      value.length > 4096
    ) {
      return { valid: false };
    }
    entries.push([key, value]);
  }
  return {
    valid: true,
    headers:
      entries.length > 0 ? Object.fromEntries(entries) : undefined,
  };
}

interface SettingsPanelProps {
  settings: SettingsView | null;
  loading: boolean;
  saving: boolean;
  error: string;
  notice: string;
  indexBuilding: boolean;
  indexStatus: IndexStatus | null;
  indexError: string;
  onBuildIndex(input: SettingsInput): void;
  onSave(input: SettingsInput): void;
  onOpenMemory(path: string): void;
  onCreateMemory(scope: MemoryScope): void;
  onDeleteMemory(scope: MemoryScope, name: string): void;
  onOpenMcpConfig(): void;
  onAuthorizeMcp(name: string): void;
  onRevokeMcpAuth(name: string): void;
  onClose(): void;
}

export function SettingsPanel({
  settings,
  loading,
  saving,
  error,
  notice,
  indexBuilding,
  indexStatus,
  indexError,
  onBuildIndex,
  onSave,
  onOpenMemory,
  onCreateMemory,
  onDeleteMemory,
  onOpenMcpConfig,
  onAuthorizeMcp,
  onRevokeMcpAuth,
  onClose,
}: SettingsPanelProps) {
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [activeProviderId, setActiveProviderId] = useState("");
  const [activeModelId, setActiveModelId] = useState("");
  const [headerDrafts, setHeaderDrafts] = useState<
    Record<string, string>
  >({});
  const [effort, setEffort] = useState<EffortLevel>("high");
  const [diffView, setDiffView] = useState<DiffView>("inline");
  const [maxSteps, setMaxSteps] = useState("50");
  const [maxParallelTools, setMaxParallelTools] = useState("4");
  const [commandTimeout, setCommandTimeout] = useState("3600");
  const [approvalTimeout, setApprovalTimeout] = useState("120");
  const [contextWindow, setContextWindow] = useState("1000000");
  const [keepTurns, setKeepTurns] = useState("5");
  const [embeddingModel, setEmbeddingModel] = useState("");
  const [embeddingBaseUrl, setEmbeddingBaseUrl] = useState("");
  const [embeddingApiKey, setEmbeddingApiKey] = useState("");
  const [computerUseEnabled, setComputerUseEnabled] = useState(true);
  const [computerTtl, setComputerTtl] = useState("600");
  const [computerIdle, setComputerIdle] = useState("90");
  const [computerDeniedApps, setComputerDeniedApps] = useState("");
  const [computerAuditEnabled, setComputerAuditEnabled] =
    useState(true);
  const [showKey, setShowKey] = useState(false);
  const [showEmbeddingKey, setShowEmbeddingKey] = useState(false);

  useEffect(() => {
    if (!settings) {
      return;
    }
    const nextProviders = settings.providers.map((provider) => ({
      ...provider,
      ...(provider.headers
        ? { headers: { ...provider.headers } }
        : {}),
      models: provider.models.map((model) => ({ ...model })),
    }));
    setProviders(nextProviders);
    setActiveProviderId(settings.activeProviderId);
    setActiveModelId(settings.activeModelId);
    setHeaderDrafts(
      Object.fromEntries(
        nextProviders.map((provider) => [
          provider.id,
          headersDraftText(provider.headers),
        ]),
      ),
    );
    setEffort(settings.effort);
    setDiffView(settings.diffView);
    setMaxSteps(String(settings.maxSteps));
    setMaxParallelTools(String(settings.maxParallelTools));
    setCommandTimeout(String(settings.commandTimeoutSeconds));
    setApprovalTimeout(String(settings.approvalTimeoutSeconds));
    setContextWindow(String(settings.contextWindowTokens));
    setKeepTurns(String(settings.keepLastUserTurns));
    setEmbeddingModel(settings.embeddingModel);
    setEmbeddingBaseUrl(settings.embeddingBaseUrl);
    setEmbeddingApiKey(settings.embeddingApiKey);
    setComputerUseEnabled(settings.computerUseEnabled);
    setComputerTtl(String(settings.computerSessionTtlSeconds));
    setComputerIdle(String(settings.computerSessionIdleSeconds));
    setComputerDeniedApps(settings.computerDeniedApps);
    setComputerAuditEnabled(settings.computerAuditEnabled);
    setShowKey(false);
    setShowEmbeddingKey(false);
  }, [settings]);

  const activeProvider =
    providers.find((provider) => provider.id === activeProviderId) ??
    providers[0];
  const activeModel =
    activeProvider?.models.find(
      (model) => model.id === activeModelId,
    ) ?? activeProvider?.models[0];
  const activeApi = activeProvider?.api ?? DEFAULT_API_PROTOCOL;

  function currentInput(): SettingsInput {
    const cleanedProviders = providers.map((provider) => {
      const parsedHeaders = parseHeadersDraft(
        headerDrafts[provider.id] ?? "",
      );
      return {
        id: provider.id.trim(),
        name: provider.name.trim(),
        api: provider.api,
        baseUrl: provider.baseUrl.trim().replace(/\/+$/, ""),
        apiKey: provider.apiKey.trim(),
        ...(parsedHeaders.headers
          ? { headers: parsedHeaders.headers }
          : {}),
        models: provider.models.map((model) => ({
          id: model.id.trim(),
          ...(model.label?.trim()
            ? { label: model.label.trim() }
            : {}),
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
      };
    });
    return {
      activeProviderId: activeProviderId.trim(),
      activeModelId: activeModelId.trim(),
      providers: cleanedProviders,
      apiKey: activeProvider?.apiKey.trim() ?? "",
      model: activeModel?.id.trim() ?? "",
      baseUrl: activeProvider?.baseUrl.trim() ?? "",
      api: activeApi,
      effort,
      diffView,
      maxSteps: Number(maxSteps),
      maxParallelTools: Number(maxParallelTools),
      commandTimeoutSeconds: Number(commandTimeout),
      approvalTimeoutSeconds: Number(approvalTimeout),
      contextWindowTokens: Number(contextWindow),
      keepLastUserTurns: Number(keepTurns),
      embeddingModel: embeddingModel.trim(),
      embeddingBaseUrl: embeddingBaseUrl.trim(),
      embeddingApiKey: embeddingApiKey.trim(),
      computerUseEnabled,
      computerSessionTtlSeconds: Number(computerTtl),
      computerSessionIdleSeconds: Number(computerIdle),
      computerDeniedApps: computerDeniedApps.trim(),
      computerAuditEnabled,
    };
  }

  function providersValid(): boolean {
    if (providers.length === 0) {
      return false;
    }
    const ids = new Set<string>();
    for (const provider of providers) {
      const id = provider.id.trim();
      if (
        !id ||
        id !== provider.id ||
        !/^[a-z0-9][a-z0-9._-]*$/.test(id) ||
        ids.has(id)
      ) {
        return false;
      }
      ids.add(id);
      if (!provider.name.trim() || !provider.baseUrl.trim()) {
        return false;
      }
      if (!parseHeadersDraft(headerDrafts[provider.id] ?? "").valid) {
        return false;
      }
      if (provider.models.length === 0) {
        return false;
      }
      const modelIds = new Set<string>();
      for (const model of provider.models) {
        const modelId = model.id.trim();
        if (!modelId || modelId !== model.id || modelIds.has(modelId)) {
          return false;
        }
        if (
          model.contextWindowTokens !== undefined &&
          (!Number.isInteger(model.contextWindowTokens) ||
            model.contextWindowTokens < 1024 ||
            model.contextWindowTokens > 10_000_000)
        ) {
          return false;
        }
        modelIds.add(modelId);
      }
    }
    const active = providers.find(
      (provider) => provider.id === activeProviderId,
    );
    return Boolean(
      active &&
        active.models.some((model) => model.id === activeModelId),
    );
  }

  function formValid(): boolean {
    return (
      providersValid() &&
      numbersValid() &&
      settings !== null
    );
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!formValid()) {
      return;
    }
    onSave(currentInput());
  }

  function handleBuild() {
    if (!formValid()) {
      return;
    }
    onBuildIndex(currentInput());
  }

  function updateProvider(
    providerId: string,
    patch: Partial<ProviderView>,
  ) {
    setProviders((current) =>
      current.map((provider) =>
        provider.id === providerId
          ? { ...provider, ...patch }
          : provider,
      ),
    );
  }

  function renameProviderId(previousId: string, nextId: string) {
    setProviders((current) =>
      current.map((provider) =>
        provider.id === previousId
          ? { ...provider, id: nextId }
          : provider,
      ),
    );
    setHeaderDrafts((current) => {
      const next = { ...current };
      next[nextId] = current[previousId] ?? "";
      delete next[previousId];
      return next;
    });
    if (activeProviderId === previousId) {
      setActiveProviderId(nextId);
    }
  }

  function selectModel(providerId: string, modelId: string) {
    const provider = providers.find(
      (item) => item.id === providerId,
    );
    const model = provider?.models.find(
      (item) => item.id === modelId,
    );
    setActiveProviderId(providerId);
    setActiveModelId(modelId);
    if (model?.defaultEffort) {
      setEffort(model.defaultEffort);
    }
  }

  function selectProvider(providerId: string) {
    const provider = providers.find(
      (item) => item.id === providerId,
    );
    if (!provider) {
      return;
    }
    selectModel(providerId, provider.models[0]?.id ?? "");
  }

  function addProvider() {
    const used = new Set(providers.map((provider) => provider.id));
    let index = providers.length + 1;
    let id = `provider-${index}`;
    while (used.has(id)) {
      index += 1;
      id = `provider-${index}`;
    }
    const defaults = API_PROTOCOL_DEFAULTS[DEFAULT_API_PROTOCOL];
    const provider: ProviderView = {
      id,
      name: `Provider ${index}`,
      api: DEFAULT_API_PROTOCOL,
      baseUrl: defaults.baseUrl,
      apiKey: "",
      models: [{ id: defaults.model }],
    };
    setProviders([...providers, provider]);
    setHeaderDrafts({ ...headerDrafts, [id]: "" });
    setActiveProviderId(id);
    setActiveModelId(defaults.model);
  }

  function removeProvider(providerId: string) {
    if (providers.length <= 1) {
      return;
    }
    const next = providers.filter(
      (provider) => provider.id !== providerId,
    );
    setProviders(next);
    setHeaderDrafts((current) => {
      const draft = { ...current };
      delete draft[providerId];
      return draft;
    });
    if (activeProviderId === providerId) {
      selectProviderFromList(next);
    }
  }

  function selectProviderFromList(list: ProviderView[]) {
    const provider = list[0];
    if (!provider) {
      return;
    }
    setActiveProviderId(provider.id);
    setActiveModelId(provider.models[0]?.id ?? "");
    if (provider.models[0]?.defaultEffort) {
      setEffort(provider.models[0].defaultEffort);
    }
  }

  function updateModel(
    providerId: string,
    modelIndex: number,
    patch: Partial<ProviderView["models"][number]>,
  ) {
    setProviders((current) =>
      current.map((provider) =>
        provider.id === providerId
          ? {
              ...provider,
              models: provider.models.map((model, index) =>
                index === modelIndex
                  ? { ...model, ...patch }
                  : model,
              ),
            }
          : provider,
      ),
    );
  }

  function renameModelId(
    providerId: string,
    modelIndex: number,
    nextId: string,
  ) {
    const provider = providers.find(
      (item) => item.id === providerId,
    );
    const previousId = provider?.models[modelIndex]?.id;
    updateModel(providerId, modelIndex, { id: nextId });
    if (
      activeProviderId === providerId &&
      previousId !== undefined &&
      activeModelId === previousId
    ) {
      setActiveModelId(nextId);
    }
  }

  function addModel(providerId: string) {
    const provider = providers.find(
      (item) => item.id === providerId,
    );
    if (!provider) {
      return;
    }
    const used = new Set(provider.models.map((model) => model.id));
    let index = provider.models.length + 1;
    let id = `model-${index}`;
    while (used.has(id)) {
      index += 1;
      id = `model-${index}`;
    }
    updateProvider(providerId, {
      models: [...provider.models, { id }],
    });
    if (activeProviderId === providerId) {
      setActiveModelId(id);
    }
  }

  function removeModel(providerId: string, modelIndex: number) {
    const provider = providers.find(
      (item) => item.id === providerId,
    );
    if (!provider || provider.models.length <= 1) {
      return;
    }
    const removedId = provider.models[modelIndex]?.id;
    const nextModels = provider.models.filter(
      (_model, index) => index !== modelIndex,
    );
    updateProvider(providerId, { models: nextModels });
    if (
      activeProviderId === providerId &&
      removedId === activeModelId
    ) {
      setActiveModelId(nextModels[0]?.id ?? "");
    }
  }

  function changeProviderApi(
    providerId: string,
    nextApi: ApiProtocol,
  ) {
    const provider = providers.find(
      (item) => item.id === providerId,
    );
    if (!provider || provider.api === nextApi) {
      return;
    }
    const previousDefaults = API_PROTOCOL_DEFAULTS[provider.api];
    const targetDefaults = API_PROTOCOL_DEFAULTS[nextApi];
    const currentBaseUrl = provider.baseUrl.trim();
    updateProvider(providerId, {
      api: nextApi,
      baseUrl:
        !currentBaseUrl ||
        currentBaseUrl.replace(/\/+$/, "") ===
          previousDefaults.baseUrl
          ? targetDefaults.baseUrl
          : provider.baseUrl,
    });
  }

  function numbersValid(): boolean {
    return (
      isIntegerInRange(maxSteps, 1, 100) &&
      isIntegerInRange(maxParallelTools, 1, 16) &&
      isNumberInRange(commandTimeout, 1, 3600) &&
      isNumberInRange(approvalTimeout, 1, 3600) &&
      isIntegerInRange(contextWindow, 1024, 10_000_000) &&
      isIntegerInRange(keepTurns, 0, 50) &&
      isIntegerInRange(computerTtl, 30, 3600) &&
      isIntegerInRange(computerIdle, 10, 3600)
    );
  }

  const canSave =
    settings !== null &&
    !saving &&
    providersValid() &&
    numbersValid();

  return (
    <section className="settings-panel" aria-label="Settings">
      <header className="settings-header">
        <h2>Settings</h2>
        <button
          className="history-close"
          type="button"
          aria-label="Close settings"
          onClick={onClose}
        >
          ×
        </button>
      </header>

      <div className="settings-body">
        {loading && !settings ? (
          <p className="settings-loading">Loading settings...</p>
        ) : !settings ? (
          <p className="settings-loading">Settings are unavailable.</p>
        ) : (
          <form
            id="ling-settings-form"
            onSubmit={handleSubmit}
            noValidate
          >
            <p className="settings-section">Model provider</p>

            <div className="settings-grid">
              <label className="settings-field">
                <span className="settings-label">
                  Active provider
                </span>
                <select
                  className="settings-input"
                  value={activeProviderId}
                  onChange={(event) =>
                    selectProvider(event.target.value)
                  }
                >
                  {providers.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.name || provider.id}
                    </option>
                  ))}
                </select>
              </label>

              <label className="settings-field">
                <span className="settings-label">Active model</span>
                <select
                  className="settings-input"
                  value={activeModelId}
                  onChange={(event) =>
                    selectModel(
                      activeProviderId,
                      event.target.value,
                    )
                  }
                >
                  {(activeProvider?.models ?? []).map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.label || model.id}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <p className="settings-hint">
              Switching the active model selects the provider for the
              next sidecar start. Models with a default effort update
              the reasoning effort automatically.
            </p>

            <div className="settings-provider-toolbar">
              <span className="settings-label">
                Providers ({providers.length})
              </span>
              <button
                className="settings-memory-button"
                type="button"
                onClick={addProvider}
              >
                Add provider
              </button>
            </div>

            {providers.map((provider, providerIndex) => {
              const isActive = provider.id === activeProviderId;
              return (
                <div
                  key={providerIndex}
                  className={`settings-provider-card${
                    isActive
                      ? " settings-provider-card--active"
                      : ""
                  }`}
                >
                  <div className="settings-provider-header">
                    <span className="settings-provider-title">
                      {provider.name || provider.id || "Provider"}
                    </span>
                    <div className="settings-provider-actions">
                      {isActive ? (
                        <span className="settings-provider-badge">
                          Active
                        </span>
                      ) : (
                        <button
                          className="settings-memory-button"
                          type="button"
                          onClick={() =>
                            selectProvider(provider.id)
                          }
                        >
                          Use
                        </button>
                      )}
                      <button
                        className="settings-memory-button settings-memory-action--danger"
                        type="button"
                        disabled={providers.length <= 1}
                        onClick={() =>
                          removeProvider(provider.id)
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </div>

                  <div className="settings-grid">
                    <label className="settings-field">
                      <span className="settings-label">
                        Provider ID
                      </span>
                      <input
                        className="settings-input"
                        value={provider.id}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(event) =>
                          renameProviderId(
                            provider.id,
                            event.target.value,
                          )
                        }
                      />
                      <p className="settings-hint">
                        Lowercase letters, numbers, ., _, -
                      </p>
                    </label>
                    <label className="settings-field">
                      <span className="settings-label">Name</span>
                      <input
                        className="settings-input"
                        value={provider.name}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(event) =>
                          updateProvider(provider.id, {
                            name: event.target.value,
                          })
                        }
                      />
                    </label>
                  </div>

                  <div className="settings-field">
                    <label
                      className="settings-label"
                      htmlFor={`ling-api-key-${providerIndex}`}
                    >
                      API Key
                    </label>
                    <div className="settings-key-input">
                      <input
                        id={`ling-api-key-${providerIndex}`}
                        className="settings-input settings-input--key"
                        type={showKey ? "text" : "password"}
                        value={provider.apiKey}
                        placeholder="sk-..."
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) =>
                          updateProvider(provider.id, {
                            apiKey: event.target.value,
                          })
                        }
                      />
                      <button
                        className="settings-eye"
                        type="button"
                        aria-label={
                          showKey ? "Hide API key" : "Show API key"
                        }
                        title={
                          showKey ? "Hide API key" : "Show API key"
                        }
                        onClick={() =>
                          setShowKey((value) => !value)
                        }
                      >
                        {showKey ? <EyeOffIcon /> : <EyeIcon />}
                      </button>
                    </div>
                  </div>

                  <div className="settings-grid">
                    <label className="settings-field">
                      <span className="settings-label">
                        API protocol
                      </span>
                      <select
                        className="settings-input"
                        value={provider.api}
                        onChange={(event) =>
                          changeProviderApi(
                            provider.id,
                            event.target.value as ApiProtocol,
                          )
                        }
                      >
                        {API_PROTOCOL_OPTIONS.map((option) => (
                          <option
                            key={option.value}
                            value={option.value}
                          >
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="settings-field">
                      <span className="settings-label">
                        API Base URL
                      </span>
                      <input
                        className="settings-input"
                        value={provider.baseUrl}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(event) =>
                          updateProvider(provider.id, {
                            baseUrl: event.target.value,
                          })
                        }
                      />
                    </label>
                  </div>

                  <label className="settings-field">
                    <span className="settings-label">
                      Headers (JSON, optional)
                    </span>
                    <input
                      className="settings-input"
                      value={headerDrafts[provider.id] ?? ""}
                      placeholder='{"X-Custom-Header": "value"}'
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(event) =>
                        setHeaderDrafts({
                          ...headerDrafts,
                          [provider.id]: event.target.value,
                        })
                      }
                    />
                  </label>

                  <div className="settings-provider-models">
                    <div className="settings-provider-models__header">
                      <span className="settings-label">
                        Models ({provider.models.length})
                      </span>
                      <button
                        className="settings-memory-button"
                        type="button"
                        onClick={() => addModel(provider.id)}
                      >
                        Add model
                      </button>
                    </div>
                    {provider.models.map((model, modelIndex) => (
                      <div
                        className="settings-model-row"
                        key={modelIndex}
                      >
                        <div className="settings-grid">
                          <label className="settings-field">
                            <span className="settings-label">
                              Model ID
                            </span>
                            <input
                              className="settings-input"
                              value={model.id}
                              spellCheck={false}
                              autoComplete="off"
                              onChange={(event) =>
                                renameModelId(
                                  provider.id,
                                  modelIndex,
                                  event.target.value,
                                )
                              }
                            />
                          </label>
                          <label className="settings-field">
                            <span className="settings-label">
                              Label
                            </span>
                            <input
                              className="settings-input"
                              value={model.label ?? ""}
                              placeholder={model.id}
                              spellCheck={false}
                              autoComplete="off"
                              onChange={(event) =>
                                updateModel(
                                  provider.id,
                                  modelIndex,
                                  {
                                    label: event.target.value,
                                  },
                                )
                              }
                            />
                          </label>
                          <label className="settings-field">
                            <span className="settings-label">
                              Context tokens
                            </span>
                            <input
                              className="settings-input"
                              type="number"
                              min={1024}
                              max={10000000}
                              value={model.contextWindowTokens ?? ""}
                              placeholder="Inherit"
                              onChange={(event) => {
                                const raw = event.target.value.trim();
                                const value =
                                  raw === "" ? undefined : Number(raw);
                                updateModel(
                                  provider.id,
                                  modelIndex,
                                  {
                                    contextWindowTokens:
                                      value !== undefined &&
                                      Number.isFinite(value)
                                        ? value
                                        : undefined,
                                  },
                                );
                              }}
                            />
                          </label>
                          <label className="settings-field">
                            <span className="settings-label">
                              Default effort
                            </span>
                            <select
                              className="settings-input"
                              value={model.defaultEffort ?? ""}
                              onChange={(event) =>
                                updateModel(
                                  provider.id,
                                  modelIndex,
                                  {
                                    defaultEffort:
                                      (event.target.value ||
                                        undefined) as
                                        | EffortLevel
                                        | undefined,
                                  },
                                )
                              }
                            >
                              <option value="">Inherit</option>
                              <option value="low">Low</option>
                              <option value="medium">Medium</option>
                              <option value="high">High</option>
                              <option value="xhigh">
                                Extra high
                              </option>
                              <option value="max">Max</option>
                            </select>
                          </label>
                        </div>
                        <div className="settings-model-row__footer">
                          <label className="settings-checkbox">
                            <input
                              type="checkbox"
                              checked={
                                model.supportsVision ?? false
                              }
                              onChange={(event) =>
                                updateModel(
                                  provider.id,
                                  modelIndex,
                                  {
                                    supportsVision:
                                      event.target.checked,
                                  },
                                )
                              }
                            />
                            <span className="settings-label">
                              Supports vision
                            </span>
                          </label>
                          <button
                            className="settings-memory-button settings-memory-action--danger"
                            type="button"
                            disabled={provider.models.length <= 1}
                            onClick={() =>
                              removeModel(
                                provider.id,
                                modelIndex,
                              )
                            }
                          >
                            Remove model
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}

            <p className="settings-section">Semantic search (optional)</p>

            <div className="settings-field">
              <label
                className="settings-label"
                htmlFor="ling-embedding-model"
              >
                Embedding model
              </label>
              <input
                id="ling-embedding-model"
                className="settings-input"
                value={embeddingModel}
                placeholder="text-embedding-v4"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) =>
                  setEmbeddingModel(event.target.value)
                }
              />
              <p className="settings-hint">
                Change this when using another provider.
              </p>
            </div>

            <label className="settings-field">
              <span className="settings-label">
                Embedding base URL
              </span>
              <input
                className="settings-input"
                value={embeddingBaseUrl}
                placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) =>
                  setEmbeddingBaseUrl(event.target.value)
                }
              />
            </label>

            <div className="settings-field">
              <label
                className="settings-label"
                htmlFor="ling-embedding-key"
              >
                Embedding API Key
              </label>
              <div className="settings-key-input">
                <input
                  id="ling-embedding-key"
                  className="settings-input settings-input--key"
                  type={showEmbeddingKey ? "text" : "password"}
                  value={embeddingApiKey}
                  placeholder={
                    activeApi !== "anthropic-messages"
                      ? "Defaults to the API Key above"
                      : "Required for Anthropic embeddings"
                  }
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) =>
                    setEmbeddingApiKey(event.target.value)
                  }
                />
                <button
                  className="settings-eye"
                  type="button"
                  aria-label={
                    showEmbeddingKey
                      ? "Hide embedding API key"
                      : "Show embedding API key"
                  }
                  title={
                    showEmbeddingKey
                      ? "Hide embedding API key"
                      : "Show embedding API key"
                  }
                  onClick={() =>
                    setShowEmbeddingKey((value) => !value)
                  }
                >
                  {showEmbeddingKey ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
              <p className="settings-hint">
                {activeApi === "anthropic-messages"
                  ? "Anthropic chat keys are not reused; leave empty for keyword-only search."
                  : "Leave empty for keyword-only search."}
              </p>
            </div>

            <div className="settings-examples">
              <p className="settings-examples__title">
                Compatible providers
              </p>
              <div className="settings-example">
                <span className="settings-example__name">
                  Alibaba Cloud
                </span>
                <span className="settings-example__value">
                  dashscope.aliyuncs.com/compatible-mode/v1 ·
                  text-embedding-v4
                </span>
              </div>
              <div className="settings-example">
                <span className="settings-example__name">
                  SiliconFlow
                </span>
                <span className="settings-example__value">
                  api.siliconflow.cn/v1 · BAAI/bge-m3
                </span>
              </div>
              <p className="settings-hint">
                DeepSeek has no embeddings API. The chat key is reused
                only when both base URLs match.
              </p>
            </div>

            <p className="settings-section">Code index</p>

            <div className="settings-index">
              <div className="settings-index__row">
                <span className="settings-index__percent">
                  {indexStatus ? `${indexStatus.percent}%` : "—"}
                </span>
                <span className="settings-index__count">
                  {indexStatus
                    ? `${indexStatus.indexedFiles} / ${
                        indexStatus.model
                          ? indexStatus.files
                          : indexStatus.totalFiles
                      } files indexed`
                    : "Checking index..."}
                </span>
                <button
                  className="settings-index__button"
                  type="button"
                  title="Save settings and build or refresh the code index"
                  disabled={indexBuilding || !canSave}
                  onClick={handleBuild}
                >
                  <RefreshIcon
                    className={indexBuilding ? "spinning" : undefined}
                  />
                  <span>
                    {indexBuilding ? "Building..." : "Build index"}
                  </span>
                </button>
              </div>
              <div
                className={`settings-index__bar${
                  indexStatus ? "" : " settings-index__bar--loading"
                }`}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={indexStatus?.percent ?? 0}
              >
                <div
                  className="settings-index__fill"
                  style={
                    indexStatus
                      ? { width: `${indexStatus.percent}%` }
                      : undefined
                  }
                />
              </div>
              <p className="settings-hint">
                {indexStatus
                  ? `${indexStatus.chunks} chunks · ${indexStatus.vectors} vectors. `
                  : "Builds the keyword and vector index. "}
                Incremental (only changed chunks are re-embedded).
                Build saves the settings above first. Dependencies and
                build output (node_modules, .venv, dist) are skipped.
              </p>
            </div>
            {indexError ? (
              <p className="settings-error" role="alert">
                {indexError}
              </p>
            ) : null}

            <p className="settings-section">Model behavior</p>

            <label className="settings-field">
              <span className="settings-label">Reasoning effort</span>
              <select
                className="settings-input"
                value={effort}
                onChange={(event) =>
                  setEffort(event.target.value as EffortLevel)
                }
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="xhigh">Extra high</option>
                <option value="max">Max</option>
              </select>
            </label>

            <label className="settings-field">
              <span className="settings-label">Diff view</span>
              <select
                className="settings-input"
                value={diffView}
                onChange={(event) =>
                  setDiffView(event.target.value as DiffView)
                }
              >
                <option value="inline">Inline</option>
                <option value="sideBySide">Side by side</option>
              </select>
            </label>

            <p className="settings-section">Agent</p>

            <div className="settings-grid">
              <label className="settings-field">
                <span className="settings-label">
                  Max steps per message
                </span>
                <input
                  className="settings-input"
                  type="number"
                  min={1}
                  max={100}
                  value={maxSteps}
                  onChange={(event) => setMaxSteps(event.target.value)}
                />
              </label>

              <label className="settings-field">
                <span className="settings-label">Parallel tools</span>
                <input
                  className="settings-input"
                  type="number"
                  min={1}
                  max={16}
                  value={maxParallelTools}
                  onChange={(event) =>
                    setMaxParallelTools(event.target.value)
                  }
                />
              </label>

              <label className="settings-field">
                <span className="settings-label">
                  Command timeout (s)
                </span>
                <input
                  className="settings-input"
                  type="number"
                  min={1}
                  max={3600}
                  value={commandTimeout}
                  onChange={(event) =>
                    setCommandTimeout(event.target.value)
                  }
                />
              </label>

              <label className="settings-field">
                <span className="settings-label">
                  Approval timeout (s)
                </span>
                <input
                  className="settings-input"
                  type="number"
                  min={1}
                  max={3600}
                  value={approvalTimeout}
                  onChange={(event) =>
                    setApprovalTimeout(event.target.value)
                  }
                />
              </label>
            </div>

            <p className="settings-section">Computer use</p>

            <label className="settings-field settings-checkbox">
              <input
                type="checkbox"
                checked={computerUseEnabled}
                onChange={(event) =>
                  setComputerUseEnabled(event.target.checked)
                }
              />
              <span className="settings-label">
                Allow Ling to control native Windows applications
              </span>
            </label>
            <p className="settings-hint">
              One takeover approval covers the whole desktop until Stop,
              timeout, or you touch the mouse or keyboard. Terminals,
              password managers, UAC, and elevated windows stay blocked.
            </p>

            <div className="settings-grid">
              <label className="settings-field">
                <span className="settings-label">
                  Control session TTL (s)
                </span>
                <input
                  className="settings-input"
                  type="number"
                  min={30}
                  max={3600}
                  value={computerTtl}
                  onChange={(event) =>
                    setComputerTtl(event.target.value)
                  }
                />
              </label>

              <label className="settings-field">
                <span className="settings-label">
                  Idle timeout (s)
                </span>
                <input
                  className="settings-input"
                  type="number"
                  min={10}
                  max={3600}
                  value={computerIdle}
                  onChange={(event) =>
                    setComputerIdle(event.target.value)
                  }
                />
              </label>
            </div>

            <label className="settings-field">
              <span className="settings-label">
                Blocked applications (optional)
              </span>
              <input
                className="settings-input"
                value={computerDeniedApps}
                placeholder="slack.exe, discord.exe"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) =>
                  setComputerDeniedApps(event.target.value)
                }
              />
              <p className="settings-hint">
                Comma-separated executable names. These windows can never
                be controlled, even after takeover.
              </p>
            </label>

            <label className="settings-field settings-checkbox">
              <input
                type="checkbox"
                checked={computerAuditEnabled}
                onChange={(event) =>
                  setComputerAuditEnabled(event.target.checked)
                }
              />
              <span className="settings-label">
                Write a local JSONL audit trail
              </span>
            </label>

            <p className="settings-section">Context</p>

            <label className="settings-field">
              <span className="settings-label">Context window tokens</span>
              <input
                className="settings-input"
                type="number"
                min={1024}
                max={10000000}
                value={contextWindow}
                onChange={(event) =>
                  setContextWindow(event.target.value)
                }
              />
            </label>

            <label className="settings-field">
              <span className="settings-label">
                Keep recent user turns
              </span>
              <input
                className="settings-input"
                type="number"
                min={0}
                max={50}
                value={keepTurns}
                onChange={(event) => setKeepTurns(event.target.value)}
              />
            </label>

            <p className="settings-section">MCP</p>
            <p className="settings-hint">
              External stdio and HTTP tools. Servers run only when their
              tools are used; configuration changes apply on the next turn.
            </p>
            <div className="settings-mcp-heading">
              <span
                className="settings-mcp-path"
                title={settings.mcpConfigPath}
              >
                {settings.mcpConfigPath}
              </span>
              <button
                className="settings-memory-button"
                type="button"
                onClick={onOpenMcpConfig}
              >
                Edit config
              </button>
            </div>
            {settings.mcpIssues.length > 0 ? (
              <div className="settings-memory-diagnostics" role="alert">
                {settings.mcpIssues.map((issue, index) => (
                  <p key={`${issue.name ?? "config"}:${index}`}>
                    {issue.name ? `${issue.name}: ` : ""}
                    {issue.message}
                  </p>
                ))}
              </div>
            ) : null}
            {settings.mcpServers.length === 0 ? (
              <p className="settings-hint">
                No MCP servers configured.
              </p>
            ) : (
              <ul className="settings-mcp-servers">
                {settings.mcpServers.map((server) => (
                  <McpServerRow
                    key={server.name}
                    server={server}
                    onAuthorize={() =>
                      onAuthorizeMcp(server.name)
                    }
                    onRevoke={() =>
                      onRevokeMcpAuth(server.name)
                    }
                  />
                ))}
              </ul>
            )}

            <p className="settings-section">Skills</p>
            {settings.skills.length === 0 ? (
              <p className="settings-hint">No skills found.</p>
            ) : (
              <ul className="settings-skills">
                {settings.skills.map((skill) => (
                  <li className="settings-skill" key={skill.name}>
                    <div className="settings-skill-heading">
                      <span className="settings-skill-name">
                        {skill.name}
                      </span>
                      <span className="settings-skill-source">
                        {skill.source}
                      </span>
                    </div>
                    <span
                      className="settings-skill-path"
                      title={skill.path}
                    >
                      {skill.path}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <p className="settings-section">Memory</p>
            <p className="settings-hint">
              Durable project and global guidance. Files are reloaded
              into the system prompt on the next user turn.
            </p>
            <div className="settings-memory-actions">
              <button
                className="settings-memory-button"
                type="button"
                onClick={() => onCreateMemory("workspace")}
              >
                New project memory
              </button>
              <button
                className="settings-memory-button"
                type="button"
                onClick={() => onCreateMemory("global")}
              >
                New global memory
              </button>
            </div>
            {settings.memoryDiagnostics.length > 0 ? (
              <div className="settings-memory-diagnostics" role="alert">
                {settings.memoryDiagnostics.map((item) => (
                  <p key={item}>{item}</p>
                ))}
              </div>
            ) : null}
            {settings.memories.length === 0 ? (
              <p className="settings-hint">No memories found.</p>
            ) : (
              <ul className="settings-memories">
                {settings.memories.map((memory) => {
                  const mode =
                    memory.alwaysApply
                      ? "Always"
                      : memory.globs.length > 0
                        ? "Conditional"
                        : "Off";
                  return (
                    <li
                      className="settings-memory"
                      key={`${memory.scope}:${memory.name}`}
                    >
                      <div className="settings-memory-heading">
                        <span className="settings-memory-name">
                          {memory.name}
                        </span>
                        <span className="settings-memory-badge">
                          {memory.scope}
                        </span>
                        <span
                          className={`settings-memory-mode settings-memory-mode--${mode.toLowerCase()}`}
                        >
                          {mode}
                        </span>
                      </div>
                      <p className="settings-memory-description">
                        {memory.description}
                      </p>
                      {memory.globs.length > 0 ? (
                        <span className="settings-memory-globs">
                          {memory.globs.join(", ")}
                        </span>
                      ) : null}
                      <span
                        className="settings-memory-path"
                        title={memory.path}
                      >
                        {memory.relativePath}
                      </span>
                      <div className="settings-memory-item-actions">
                        <button
                          className="settings-memory-action"
                          type="button"
                          onClick={() => onOpenMemory(memory.path)}
                        >
                          Edit
                        </button>
                        <button
                          className="settings-memory-action settings-memory-action--danger"
                          type="button"
                          onClick={() =>
                            onDeleteMemory(memory.scope, memory.name)
                          }
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

          </form>
        )}
      </div>

      {settings ? (
        <div className="settings-footer">
          <div className="settings-footer-status">
            {error ? (
              <p className="settings-error" role="alert">
                {error}
              </p>
            ) : null}
            {notice ? (
              <p className="settings-notice" role="status">
                {notice}
              </p>
            ) : null}
          </div>
          <div className="settings-footer-actions">
            <button
              className="button button--secondary"
              type="button"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              className="button button--primary"
              type="submit"
              form="ling-settings-form"
              disabled={!canSave}
            >
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function McpServerRow({
  server,
  onAuthorize,
  onRevoke,
}: {
  server: McpServerStatus;
  onAuthorize(): void;
  onRevoke(): void;
}) {
  const state =
    server.state === "connected"
      ? "Connected"
      : server.state === "configured"
        ? "Configured"
        : server.state === "disabled"
          ? "Disabled"
          : server.state === "needs-auth"
            ? "Needs authorization"
          : server.state === "error"
            ? "Error"
            : "Not connected";
  return (
    <li className="settings-mcp-server">
      <div className="settings-mcp-server-heading">
        <span className="settings-memory-name">{server.name}</span>
        <span className="settings-memory-badge">{server.kind}</span>
        <span
          className={`settings-mcp-state settings-mcp-state--${server.state}`}
        >
          {state}
        </span>
        <span className="settings-mcp-tools">
          {server.toolCount} tool
          {server.toolCount === 1 ? "" : "s"}
        </span>
      </div>
      <span
        className="settings-skill-path"
        title={server.target}
      >
        {server.target}
      </span>
      {server.error ? (
        <p className="settings-mcp-error">{server.error}</p>
      ) : null}
      {server.auth === "oauth" ? (
        <div className="settings-mcp-actions">
          <button
            className="settings-memory-action"
            type="button"
            onClick={server.authorized ? onRevoke : onAuthorize}
          >
            {server.authorized ? "Revoke auth" : "Authorize"}
          </button>
        </div>
      ) : null}
    </li>
  );
}

function isIntegerInRange(
  value: string,
  min: number,
  max: number,
): boolean {
  const parsed = Number(value);
  return (
    value.trim() !== "" &&
    Number.isInteger(parsed) &&
    parsed >= min &&
    parsed <= max
  );
}

function isNumberInRange(
  value: string,
  min: number,
  max: number,
): boolean {
  const parsed = Number(value);
  return (
    value.trim() !== "" &&
    Number.isFinite(parsed) &&
    parsed >= min &&
    parsed <= max
  );
}
