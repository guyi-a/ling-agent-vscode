import { randomUUID } from "node:crypto";
import readline from "node:readline";

import {
  buildSidecarEnv,
  packageVersion,
  requireApiKey,
  resolveSidecar,
  type ApprovalMode,
  type CliOptions,
  type Effort,
  type LingConfig,
} from "../config.js";
import { SidecarClient } from "../rpc.js";
import type { JsonObject } from "../types.js";
import { AcpSessionBridge, type SidecarLike } from "./bridge.js";
import { acpModelEntries, initialAcpSelection } from "./models.js";
import {
  ACP_METHODS,
  ACP_PROMPT_CAPABILITIES,
  ACP_PROTOCOL_VERSION,
  ACP_SESSION_CAPABILITIES,
  parsePromptContent,
  type AcpToolCall,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type PermissionOption,
  type StopReason,
} from "./protocol.js";

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

/** Serves the Agent Client Protocol on stdio: `ling acp`. */
export async function runAcp(
  config: LingConfig,
  options: CliOptions,
): Promise<void> {
  const selection = initialAcpSelection(config, options);
  requireApiKey(config, selection);
  const server = new AcpServer(config, options);
  await server.run();
}

export interface AcpServerDeps {
  createClient?: () => SidecarLike;
  write?: (message: unknown) => void;
}

export class AcpServer {
  private readonly bridges = new Map<string, AcpSessionBridge>();
  private readonly pending = new Map<number, PendingRequest>();
  private readonly config: LingConfig;
  private readonly options: CliOptions;
  private readonly createClient?: () => SidecarLike;
  private readonly write: (message: unknown) => void;
  private nextRequestId = 1;
  private closed = false;
  /** Whether the client advertised form elicitation in initialize. */
  private clientSupportsFormElicitation = false;
  private surface: "acp" | "orca" = "acp";

  constructor(config: LingConfig, options: CliOptions, deps: AcpServerDeps = {}) {
    this.config = config;
    this.options = options;
    this.createClient = deps.createClient;
    this.write =
      deps.write ??
      ((message) => {
        process.stdout.write(`${JSON.stringify(message)}\n`);
      });
  }

  async run(): Promise<void> {
    const rl = readline.createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
    });
    const done = new Promise<void>((resolve) => {
      rl.on("close", () => {
        void this.shutdown().then(resolve);
      });
    });
    rl.on("line", (line) => {
      void this.handleLine(line);
    });
    const onSignal = (): void => {
      void this.shutdown().then(() => process.exit(0));
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    await done;
  }

  async handleLine(line: string): Promise<void> {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") {
      return;
    }
    const record = message as Record<string, unknown>;
    if (typeof record.method !== "string") {
      this.handleResponse(record);
      return;
    }
    const method = record.method;
    if (record.id === undefined) {
      await this.handleNotification(method, record.params);
      return;
    }
    try {
      const result = await this.handleRequest(
        method,
        record.params,
        String(record.id),
      );
      this.send({ jsonrpc: "2.0", id: record.id as number | string, result });
      if (
        method === ACP_METHODS.newSession ||
        method === ACP_METHODS.resume ||
        method === ACP_METHODS.fork
      ) {
        const sessionId =
          method === ACP_METHODS.newSession ||
          method === ACP_METHODS.fork
            ? readString(result, "sessionId")
            : readString(record.params, "sessionId");
        const bridge = sessionId ? this.bridges.get(sessionId) : undefined;
        if (bridge) {
          void bridge.announceSession().catch((error) => {
            process.stderr.write(
              `ling-acp: session announce failed: ${
                error instanceof Error ? error.message : String(error)
              }\n`,
            );
          });
        }
      }
    } catch (error) {
      this.send({
        jsonrpc: "2.0",
        id: record.id as number | string,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private handleResponse(record: Record<string, unknown>): void {
    const id = typeof record.id === "number" ? record.id : Number(record.id);
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }
    this.pending.delete(id);
    if (record.error) {
      const message =
        typeof record.error === "object" &&
        record.error &&
        typeof (record.error as Record<string, unknown>).message === "string"
          ? String((record.error as Record<string, unknown>).message)
          : "request failed";
      pending.reject(new Error(message));
      return;
    }
    pending.resolve(record.result);
  }

  private async handleNotification(
    method: string,
    params: unknown,
  ): Promise<void> {
    if (method === ACP_METHODS.cancel) {
      const sessionId = readString(params, "sessionId");
      const bridge = sessionId ? this.bridges.get(sessionId) : undefined;
      if (bridge) {
        await bridge.cancel();
      }
    }
  }

  private async handleRequest(
    method: string,
    params: unknown,
    requestId: string,
  ): Promise<unknown> {
    switch (method) {
      case ACP_METHODS.initialize: {
        const info = (params as JsonObject | null)?.clientInfo;
        this.surface = readString(info, "name") === "orca" ? "orca" : "acp";
        this.clientSupportsFormElicitation =
          readElicitationFormCapability(params);
        return {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession: false,
            sessionCapabilities: { ...ACP_SESSION_CAPABILITIES },
            promptCapabilities: { ...ACP_PROMPT_CAPABILITIES },
          },
          authMethods: [],
          serverInfo: {
            name: "ling-acp",
            version: packageVersion(),
          },
        };
      }
      case ACP_METHODS.authenticate:
        return {};
      case ACP_METHODS.newSession:
        return this.createSession(params);
      case ACP_METHODS.resume:
        return this.resumeSession(params);
      case ACP_METHODS.delete:
        return this.deleteSession(params);
      case ACP_METHODS.close:
        return this.closeSession(params);
      case ACP_METHODS.list:
        return this.listSessions(params);
      case ACP_METHODS.fork:
        return this.forkSession(params);
      case ACP_METHODS.prompt:
        return this.runPrompt(params);
      case ACP_METHODS.setMode:
        return this.setMode(params);
      case ACP_METHODS.setConfigOption:
        return this.setConfigOption(params);
      case ACP_METHODS.setModel:
        return this.setModel(params);
      default:
        throw new Error(`method not found: ${method} (${requestId})`);
    }
  }

  private createBridge(sessionId: string, cwd: string): AcpSessionBridge {
    return new AcpSessionBridge({
      sessionId,
      surface: this.surface,
      cwd,
      config: this.config,
      options: this.options,
      notify: (method, payload) => this.sendNotification(method, payload),
      requestPermission: (
        targetSessionId,
        toolCall,
        permissionOptions,
        signal,
      ) =>
        this.requestPermission(
          targetSessionId,
          toolCall,
          permissionOptions,
          signal,
        ),
      supportsFormElicitation: () => this.clientSupportsFormElicitation,
      requestElicitation: (form, signal) =>
        this.sendClientRequest(ACP_METHODS.elicitation, form, signal),
      configOptionsChanged: (current) =>
        this.sendNotification(ACP_METHODS.update, {
          sessionId,
          update: {
            sessionUpdate: "config_option_update",
            configOptions: sessionConfigOptions(current),
          },
        }),
      ...(this.createClient ? { createClient: this.createClient } : {}),
      log: (line) => process.stderr.write(`ling-acp: ${line}\n`),
    });
  }

  private async withSidecar<T>(
    workspace: string,
    run: (client: SidecarLike) => Promise<T>,
  ): Promise<T> {
    const options: CliOptions = { ...this.options, workspace };
    const client: SidecarLike = this.createClient
      ? this.createClient()
      : new SidecarClient({
          launch: resolveSidecar(options),
          env: buildSidecarEnv(this.config, options, this.surface),
          debugLog: options.debugLog,
          redact: (text) => text,
        });
    await client.start();
    try {
      const initialized = await client.call<{ protocolVersion: number }>(
        "initialize",
        {
          protocolVersion: 1,
          clientInfo: { name: "ling-acp", version: "0.1.1" },
        },
        20_000,
      );
      if (initialized.protocolVersion !== 1) {
        throw new Error(
          `Unsupported sidecar protocol: ${initialized.protocolVersion}`,
        );
      }
      return await run(client);
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  private sessionModels(bridge: AcpSessionBridge): JsonObject {
    return {
      currentModelId: bridge.currentModelId,
      availableModels: acpModelEntries(this.config).map(
        ({ modelId, name, description }) => ({
          modelId,
          name,
          description,
        }),
      ),
    };
  }

  private async createSession(params: unknown): Promise<unknown> {
    const cwd = readString(params, "cwd") ?? this.options.workspace;
    const sessionId = randomUUID();
    const bridge = this.createBridge(sessionId, cwd);
    await bridge.start({ reportUsage: false });
    this.bridges.set(sessionId, bridge);
    return {
      sessionId,
      configOptions: sessionConfigOptions(bridge),
      models: this.sessionModels(bridge),
    };
  }

  private async resumeSession(params: unknown): Promise<unknown> {
    const sessionId = readString(params, "sessionId") ?? "";
    if (!sessionId) {
      throw new Error("session/resume requires sessionId");
    }
    const existing = this.bridges.get(sessionId);
    if (existing) {
      return {
        configOptions: sessionConfigOptions(existing),
        models: this.sessionModels(existing),
      };
    }
    const cwd = readString(params, "cwd") ?? this.options.workspace;
    const bridge = this.createBridge(sessionId, cwd);
    await bridge.start({ resume: true, reportUsage: false });
    this.bridges.set(sessionId, bridge);
    return {
      configOptions: sessionConfigOptions(bridge),
      models: this.sessionModels(bridge),
    };
  }

  private async runPrompt(params: unknown): Promise<unknown> {
    const sessionId = readString(params, "sessionId") ?? "";
    const bridge = this.bridges.get(sessionId);
    if (!bridge) {
      throw new Error(`unknown session: ${sessionId}`);
    }
    const content = parsePromptContent(
      (params as { prompt?: unknown } | undefined)?.prompt,
    );
    if (!content.text && content.images.length === 0) {
      return { stopReason: "end_turn" satisfies StopReason };
    }
    const stopReason = await bridge.prompt(
      content.text,
      content.images,
      content.segments,
    );
    return { stopReason };
  }

  private async closeSession(params: unknown): Promise<unknown> {
    const sessionId = readString(params, "sessionId") ?? "";
    if (!sessionId) {
      throw new Error("session/close requires sessionId");
    }
    const bridge = this.bridges.get(sessionId);
    if (bridge) {
      this.bridges.delete(sessionId);
      await bridge.closeSession();
      return {};
    }
    for (const candidate of this.bridges.values()) {
      if (await candidate.closeChildSession(sessionId)) {
        return {};
      }
    }
    return {};
  }

  private async listSessions(params: unknown): Promise<unknown> {
    const cwd = readString(params, "cwd");
    const rawCursor =
      params && typeof params === "object" && !Array.isArray(params)
        ? (params as JsonObject).cursor
        : undefined;
    if (rawCursor !== undefined && typeof rawCursor !== "string") {
      throw new Error("session/list cursor must be a string");
    }
    const result = await this.withSidecar(
      cwd ?? this.options.workspace,
      (client) =>
        client.call<JsonObject>(
          "session.list",
          cwd ? { workspaceRoot: cwd } : {},
          20_000,
        ),
    );
    const rawSessions = Array.isArray(result.sessions)
      ? result.sessions
      : [];
    const sessions = rawSessions.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return [];
      }
      const record = item as JsonObject;
      const sessionId =
        readString(record, "id") ?? readString(record, "sessionId");
      const sessionCwd =
        readString(record, "workspaceRoot") ?? readString(record, "cwd");
      if (!sessionId || !sessionCwd) {
        return [];
      }
      const title = readString(record, "title");
      const updatedAt =
        typeof record.updatedAt === "number" &&
        Number.isFinite(record.updatedAt)
          ? new Date(record.updatedAt).toISOString()
          : undefined;
      return [
        {
          sessionId,
          cwd: sessionCwd,
          ...(title ? { title } : {}),
          ...(updatedAt ? { updatedAt } : {}),
        },
      ];
    });
    return { sessions, nextCursor: null };
  }

  private async forkSession(params: unknown): Promise<unknown> {
    const sessionId = readString(params, "sessionId") ?? "";
    if (!sessionId) {
      throw new Error("session/fork requires sessionId");
    }
    const cwd = readString(params, "cwd") ?? this.options.workspace;
    const result = await this.withSidecar(cwd, (client) =>
      client.call<JsonObject>(
        "session.fork",
        { sessionId, workspaceRoot: cwd },
        20_000,
      ),
    );
    const forkedId = readString(result, "sessionId");
    if (!forkedId) {
      throw new Error("session/fork returned no sessionId");
    }
    const bridge = this.createBridge(forkedId, cwd);
    await bridge.start({ resume: true, reportUsage: false });
    this.bridges.set(forkedId, bridge);
    return {
      sessionId: forkedId,
      configOptions: sessionConfigOptions(bridge),
      models: this.sessionModels(bridge),
    };
  }

  private async deleteSession(params: unknown): Promise<unknown> {
    const sessionId = readString(params, "sessionId") ?? "";
    if (!sessionId) {
      throw new Error("session/delete requires sessionId");
    }
    const bridge = this.bridges.get(sessionId);
    if (bridge) {
      this.bridges.delete(sessionId);
      await bridge.deleteSession();
    }
    return {};
  }

  private async setMode(params: unknown): Promise<unknown> {
    const sessionId = readString(params, "sessionId") ?? "";
    const modeId = readString(params, "modeId") ?? "";
    const bridge = this.bridges.get(sessionId);
    if (!bridge) {
      throw new Error(`unknown session: ${sessionId}`);
    }
    await bridge.setMode(modeId);
    return {};
  }

  private async setConfigOption(params: unknown): Promise<unknown> {
    const sessionId = readString(params, "sessionId") ?? "";
    const bridge = this.bridges.get(sessionId);
    if (!bridge) {
      throw new Error(`unknown session: ${sessionId}`);
    }
    const configId = readString(params, "configId") ?? "";
    const value = readString(params, "value") ?? "";
    if (configId === "mode") {
      await bridge.setMode(value);
    } else if (configId === "effort") {
      bridge.setEffort(value);
    } else {
      throw new Error(`unsupported config option: ${configId}`);
    }
    return { configOptions: sessionConfigOptions(bridge) };
  }

  private async setModel(params: unknown): Promise<unknown> {
    const sessionId = readString(params, "sessionId") ?? "";
    const bridge = this.bridges.get(sessionId);
    if (!bridge) {
      throw new Error(`unknown session: ${sessionId}`);
    }
    const modelId = readString(params, "modelId") ?? "";
    await bridge.setModel(modelId);
    return {};
  }

  private requestPermission(
    sessionId: string,
    toolCall: AcpToolCall,
    options: PermissionOption[],
    signal?: AbortSignal,
  ): Promise<JsonObject | null> {
    return this.sendClientRequest(
      ACP_METHODS.requestPermission,
      {
        sessionId,
        toolCall,
        options,
      },
      signal,
    );
  }

  private sendClientRequest(
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<JsonObject | null> {
    if (signal?.aborted) {
      return Promise.resolve(null);
    }
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    const response = new Promise<JsonObject | null>((resolve, reject) => {
      const onAbort = (): void => {
        if (!this.pending.delete(id)) {
          return;
        }
        cleanup();
        this.sendNotification("$/cancel_request", { requestId: id });
        resolve(null);
      };
      const cleanup = (): void => {
        signal?.removeEventListener("abort", onAbort);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (result) => {
          cleanup();
          resolve(result as JsonObject | null);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      });
    });
    this.send({ jsonrpc: "2.0", id, method, params });
    return response;
  }

  private sendNotification(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  private send(message: unknown): void {
    if (this.closed) {
      return;
    }
    this.write(message);
  }

  private async shutdown(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.reject(new Error("server shutting down"));
    }
    this.pending.clear();
    await Promise.all(
      [...this.bridges.values()].map((bridge) => bridge.dispose()),
    );
    this.bridges.clear();
  }
}

const ACP_APPROVAL_MODES: ReadonlyArray<{
  value: ApprovalMode;
  name: string;
}> = [
  { value: "manual", name: "Ask" },
  { value: "accept-write", name: "Accept edits" },
  { value: "auto", name: "Auto" },
];

function approvalModeConfigOption(mode: string): JsonObject {
  return {
    id: "mode",
    name: "Permissions",
    description: "Ling approval mode",
    category: "mode",
    type: "select",
    currentValue: mode,
    options: ACP_APPROVAL_MODES.map(({ value, name }) => ({ value, name })),
  };
}

const ACP_EFFORTS: ReadonlyArray<{
  value: Effort;
  name: string;
}> = [
  { value: "low", name: "Low" },
  { value: "medium", name: "Medium" },
  { value: "high", name: "High" },
  { value: "xhigh", name: "Extra high" },
  { value: "max", name: "Max" },
];

function effortConfigOption(effort: string): JsonObject {
  return {
    id: "effort",
    name: "Reasoning effort",
    description: "Ling reasoning effort",
    category: "thought_level",
    type: "select",
    currentValue: effort,
    options: ACP_EFFORTS.map(({ value, name }) => ({ value, name })),
  };
}

function sessionConfigOptions(bridge: AcpSessionBridge): JsonObject[] {
  return [
    approvalModeConfigOption(bridge.approvalMode),
    effortConfigOption(bridge.effortLevel),
  ];
}

function readElicitationFormCapability(params: unknown): boolean {
  if (!params || typeof params !== "object") {
    return false;
  }
  const capabilities = (params as Record<string, unknown>).clientCapabilities;
  if (!capabilities || typeof capabilities !== "object") {
    return false;
  }
  const elicitation = (capabilities as Record<string, unknown>).elicitation;
  if (!elicitation || typeof elicitation !== "object") {
    return false;
  }
  const form = (elicitation as Record<string, unknown>).form;
  return form !== undefined && form !== null;
}

function readString(params: unknown, key: string): string | undefined {
  if (!params || typeof params !== "object") {
    return undefined;
  }
  const value = (params as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

export type { JsonRpcRequest };
