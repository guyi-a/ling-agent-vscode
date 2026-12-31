import { randomUUID } from "node:crypto";
import readline from "node:readline";

import {
  packageVersion,
  requireApiKey,
  type ApprovalMode,
  type CliOptions,
  type Effort,
  type LingConfig,
} from "../config.js";
import type { JsonObject } from "../types.js";
import { AcpSessionBridge } from "./bridge.js";
import { acpModelEntries, initialAcpSelection } from "./models.js";
import {
  ACP_METHODS,
  ACP_PROTOCOL_VERSION,
  promptText,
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

class AcpServer {
  private readonly bridges = new Map<string, AcpSessionBridge>();
  private readonly pending = new Map<number, PendingRequest>();
  private readonly config: LingConfig;
  private readonly options: CliOptions;
  private nextRequestId = 1;
  private closed = false;
  /** Whether the client advertised form elicitation in initialize. */
  private clientSupportsFormElicitation = false;
  private surface: "acp" | "orca" = "acp";

  constructor(config: LingConfig, options: CliOptions) {
    this.config = config;
    this.options = options;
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

  private async handleLine(line: string): Promise<void> {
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
            promptCapabilities: {
              image: false,
              audio: false,
              embeddedContext: false,
            },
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

  private async createSession(params: unknown): Promise<unknown> {
    const cwd = readString(params, "cwd") ?? this.options.workspace;
    const sessionId = randomUUID();
    const bridge = new AcpSessionBridge({
      sessionId,
      surface: this.surface,
      cwd,
      config: this.config,
      options: this.options,
      notify: (method, payload) => this.sendNotification(method, payload),
      requestPermission: (targetSessionId, toolCall, permissionOptions) =>
        this.requestPermission(targetSessionId, toolCall, permissionOptions),
      supportsFormElicitation: () => this.clientSupportsFormElicitation,
      requestElicitation: (form) =>
        this.sendClientRequest(ACP_METHODS.elicitation, form),
      configOptionsChanged: (current) =>
        this.sendNotification(ACP_METHODS.update, {
          sessionId,
          update: {
            sessionUpdate: "config_option_update",
            configOptions: sessionConfigOptions(current),
          },
        }),
      log: (line) => process.stderr.write(`ling-acp: ${line}\n`),
    });
    await bridge.start();
    this.bridges.set(sessionId, bridge);
    return {
      sessionId,
      configOptions: sessionConfigOptions(bridge),
      models: {
        currentModelId: bridge.currentModelId,
        availableModels: acpModelEntries(this.config).map(
          ({ modelId, name, description }) => ({
            modelId,
            name,
            description,
          }),
        ),
      },
    };
  }

  private async runPrompt(params: unknown): Promise<unknown> {
    const sessionId = readString(params, "sessionId") ?? "";
    const bridge = this.bridges.get(sessionId);
    if (!bridge) {
      throw new Error(`unknown session: ${sessionId}`);
    }
    const text = promptText(
      (params as { prompt?: unknown } | undefined)?.prompt,
    );
    if (!text) {
      return { stopReason: "end_turn" satisfies StopReason };
    }
    const stopReason = await bridge.prompt(text);
    return { stopReason };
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
  ): Promise<JsonObject | null> {
    return this.sendClientRequest(ACP_METHODS.requestPermission, {
      sessionId,
      toolCall,
      options,
    });
  }

  private sendClientRequest(
    method: string,
    params: unknown,
  ): Promise<JsonObject | null> {
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    const response = new Promise<JsonObject | null>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (result) => resolve(result as JsonObject | null),
        reject,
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
    process.stdout.write(`${JSON.stringify(message)}\n`);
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
  { value: "plan", name: "Plan" },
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
