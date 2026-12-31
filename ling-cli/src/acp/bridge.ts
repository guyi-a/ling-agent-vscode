import {
  buildSidecarEnv,
  resolveSidecar,
  type ApprovalMode,
  type CliOptions,
  type Effort,
  type LingConfig,
  type ModelSelection,
} from "../config.js";
import { SidecarClient } from "../rpc.js";
import type {
  ApprovalRequest,
  JsonObject,
  QuestionItem,
  QuestionRequest,
  SessionSnapshot,
  TimelineEntry,
  UiEvent,
} from "../types.js";
import {
  ACP_METHODS,
  type AcpToolCall,
  type ElicitationFormRequest,
  type ElicitationProperty,
  type ElicitationResponse,
  type PermissionOption,
  type StopReason,
} from "./protocol.js";
import { findAcpSelection, initialAcpSelection } from "./models.js";

/** The subset of SidecarClient the bridge needs; tests inject a fake. */
export interface SidecarLike {
  start(): Promise<void>;
  call<T = unknown>(
    method: string,
    params?: JsonObject,
    timeoutMs?: number,
  ): Promise<T>;
  onEvent(listener: (event: UiEvent) => void): () => void;
  close(): Promise<void>;
}

export interface BridgeDeps {
  surface: "acp" | "orca";
  sessionId: string;
  cwd: string;
  config: LingConfig;
  options: CliOptions;
  notify: (method: string, params: JsonObject) => void;
  requestPermission: (
    sessionId: string,
    toolCall: AcpToolCall,
    options: PermissionOption[],
  ) => Promise<JsonObject | null>;
  /** Whether the client advertised ACP form elicitation when it initialized. */
  supportsFormElicitation: () => boolean;
  /** Sends an `elicitation/create` request to the client and awaits its answer. */
  requestElicitation: (
    form: ElicitationFormRequest,
  ) => Promise<JsonObject | null>;
  /** Notifies the server that session config options changed after setModel. */
  configOptionsChanged?: (bridge: AcpSessionBridge) => void;
  log: (line: string) => void;
  /** Test seam; production spawns the Ling sidecar. */
  createClient?: () => SidecarLike;
}

const TOOL_KIND_BY_NAME: Record<string, string> = {
  read_file: "read",
  list_files: "read",
  write_file: "edit",
  edit_file: "edit",
  run_command: "execute",
  search: "search",
  grep: "search",
  glob: "search",
  web_search: "search",
  web_fetch: "fetch",
  ask_user: "other",
};

const TOOL_STATUS: Record<string, string> = {
  requested: "pending",
  waiting: "pending",
  running: "in_progress",
  completed: "completed",
  success: "completed",
  failed: "failed",
  cancelled: "failed",
};

function toolKind(entry: TimelineEntry): string {
  const name = String(entry.tool?.name ?? entry.tool?.action ?? "");
  return TOOL_KIND_BY_NAME[name] ?? "other";
}

/** ACP tool statuses only advance; snapshots can replay an older status mid-run. */
const TOOL_STATUS_RANK: Record<string, number> = {
  pending: 0,
  in_progress: 1,
  completed: 2,
  failed: 2,
};

function toolStatus(entry: TimelineEntry): string {
  const status = String(entry.tool?.status ?? "pending").toLowerCase();
  return TOOL_STATUS[status] ?? "in_progress";
}

function toolTitle(entry: TimelineEntry): string {
  const name = String(entry.tool?.name ?? "tool");
  const detail = entry.tool?.target ?? entry.tool?.action ?? "";
  return detail ? `${name}: ${detail}` : name;
}

function toolCallFromEntry(entry: TimelineEntry, index: number): AcpToolCall | null {
  const tool = entry.tool;
  if (!tool) {
    return null;
  }
  const toolCallId =
    String(tool.id ?? "") || `${entry.runId ?? "run"}:${index}`;
  return {
    toolCallId,
    title: toolTitle(entry),
    kind: toolKind(entry),
    status: toolStatus(entry),
    ...(tool.details && tool.details.length > 0
      ? {
          content: tool.details.map((line) => ({
            type: "content",
            content: { type: "text", text: line },
          })),
        }
      : {}),
    ...(tool.detail ? { rawInput: tool.detail } : {}),
  };
}

function freshPermissionOptions(approval: ApprovalRequest): PermissionOption[] {
  const options: PermissionOption[] = [
    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  ];
  if (approval.allowAlways?.kind) {
    options.push({
      optionId: "allow_always",
      name: approval.allowAlways.label ?? "Always allow",
      kind: "allow_always",
    });
  }
  options.push({
    optionId: "reject_once",
    name: "Reject",
    kind: "reject_once",
  });
  return options;
}

function elicitationPropertyFor(question: QuestionItem): ElicitationProperty {
  const options = question.options ?? [];
  const title = question.question;
  const description = question.header;
  if (options.length === 0) {
    return {
      type: "string",
      title,
      ...(description ? { description } : {}),
    };
  }
  const choices = options.map((option) => ({
    const: option.label,
    title: option.label,
    ...(option.description ? { description: option.description } : {}),
  }));
  if (question.multiSelect) {
    return {
      type: "array",
      title,
      ...(description ? { description } : {}),
      items: { enum: options.map((option) => option.label) },
    };
  }
  return {
    type: "string",
    title,
    ...(description ? { description } : {}),
    oneOf: choices,
  };
}

/** Ling questions map onto one ACP form; the client draws one card per property. */
function buildElicitationForm(
  sessionId: string,
  questions: QuestionItem[],
): ElicitationFormRequest {
  const properties: Record<string, ElicitationProperty> = {};
  const required: string[] = [];
  for (const question of questions) {
    const key = question.id;
    if (!key) {
      continue;
    }
    properties[key] = elicitationPropertyFor(question);
    required.push(key);
  }
  return {
    sessionId,
    mode: "form",
    message: "",
    requestedSchema: { properties, required },
  };
}

/** ACP form content back to Ling answers: option labels stay selected, typed text is custom. */
function answersFromElicitation(
  questions: QuestionItem[],
  content: Record<string, unknown>,
): Array<{ id: string; selected: string[]; custom?: string }> {
  return questions.map((question) => {
    const labels = new Set((question.options ?? []).map((option) => option.label));
    const selected: string[] = [];
    const customParts: string[] = [];
    for (const raw of [content[question.id]].flat()) {
      if (typeof raw !== "string") {
        continue;
      }
      if (labels.has(raw)) {
        selected.push(raw);
      } else if (raw.trim()) {
        customParts.push(raw.trim());
      }
    }
    return {
      id: question.id,
      selected,
      ...(customParts.length > 0 ? { custom: customParts.join(" ") } : {}),
    };
  });
}

/** One Ling sidecar process backing one ACP session. */
export class AcpSessionBridge {
  private readonly deps: BridgeDeps;
  private client: SidecarLike | null = null;
  private snapshot: SessionSnapshot | null = null;
  private promptDone: ((reason: StopReason) => void) | null = null;
  private active = false;
  private disposed = false;
  private mode: ApprovalMode;
  private effort: Effort;
  private effortExplicit = false;
  private model: ModelSelection;
  private readonly pendingApprovals = new Set<string>();
  private readonly emittedToolCalls = new Map<string, string>();
  private readonly answeredQuestions = new Set<string>();

  constructor(deps: BridgeDeps) {
    this.deps = deps;
    this.mode = deps.options.mode;
    this.effort = deps.options.effort;
    this.model = initialAcpSelection(deps.config, deps.options);
  }

  get approvalMode(): ApprovalMode {
    return this.mode;
  }

  get effortLevel(): Effort {
    return this.effort;
  }

  get currentModelId(): string {
    return this.model.compositeId;
  }

  get sessionId(): string {
    return this.deps.sessionId;
  }

  async start(): Promise<void> {
    const options: CliOptions = {
      ...this.deps.options,
      workspace: this.deps.cwd,
    };
    const client: SidecarLike = this.deps.createClient
      ? this.deps.createClient()
      : new SidecarClient({
          launch: resolveSidecar(options),
          env: buildSidecarEnv(this.deps.config, options, this.deps.surface),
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
      client.onEvent((event) => {
        this.handleEvent(event).catch((cause) => {
          this.deps.log(
            `event handling failed: ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
          );
        });
      });
      // Start from a clean conversation: ACP clients create one session per chat.
      await client.call("session.new", {}, 20_000);
      this.client = client;
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  async prompt(text: string): Promise<StopReason> {
    const client = this.requireClient();
    if (this.active) {
      throw new Error("prompt already in progress");
    }
    this.active = true;
    const done = new Promise<StopReason>((resolve) => {
      this.promptDone = resolve;
    });
    try {
      await client.call(
        "session.start",
        {
          prompt: text,
          workspaceRoot: this.deps.cwd,
          approvalMode: this.mode,
          reasoning: this.effort,
          attachments: [],
          selections: [],
          activePaths: [],
        },
        30_000,
      );
      return await done;
    } finally {
      this.active = false;
      this.promptDone = null;
    }
  }

  async cancel(): Promise<void> {
    const client = this.client;
    if (!client) {
      return;
    }
    try {
      await client.call("session.cancel", {}, 60_000);
    } catch {
      // The sidecar may already be idle.
    }
  }

  async setMode(modeId: string): Promise<void> {
    const client = this.requireClient();
    if (!isApprovalMode(modeId)) {
      throw new Error(`unsupported mode: ${modeId}`);
    }
    await client.call("session.setMode", { mode: modeId }, 20_000);
    this.mode = modeId;
  }

  setEffort(effort: string): void {
    if (!isEffort(effort)) {
      throw new Error(`unsupported effort: ${effort}`);
    }
    this.effort = effort;
    this.effortExplicit = true;
  }

  async setModel(modelId: string): Promise<void> {
    if (this.active) {
      throw new Error("Cannot switch model while a run is active");
    }
    const selection = findAcpSelection(this.deps.config, modelId);
    if (!selection) {
      throw new Error(`unsupported model: ${modelId}`);
    }
    const client = this.requireClient();
    await client.call(
      "session.setModel",
      {
        provider: selection.providerId,
        model: selection.modelId,
        api: selection.api,
        baseUrl: selection.baseUrl,
        apiKey: selection.apiKey,
        ...(selection.headers
          ? { headers: selection.headers }
          : {}),
        contextWindowTokens: selection.contextWindowTokens,
      },
      20_000,
    );
    this.model = selection;
    if (!this.effortExplicit && selection.effort !== this.effort) {
      this.effort = selection.effort;
      this.deps.configOptionsChanged?.(this);
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const client = this.client;
    this.client = null;
    if (client) {
      await client.close().catch(() => undefined);
    }
    if (this.promptDone) {
      this.promptDone("cancelled");
      this.promptDone = null;
    }
  }

  private requireClient(): SidecarLike {
    if (!this.client) {
      throw new Error("ACP session is not started");
    }
    return this.client;
  }

  private async handleEvent(event: UiEvent): Promise<void> {
    if (this.disposed) {
      return;
    }
    switch (event.type) {
      case "session.snapshot": {
        const snapshot = event.snapshot as SessionSnapshot | undefined;
        if (snapshot) {
          await this.applySnapshot(snapshot);
        }
        return;
      }
      case "message.delta": {
        const delta = typeof event.delta === "string" ? event.delta : "";
        if (delta) {
          this.emitUpdate({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: delta },
            ...(typeof event.messageId === "string"
              ? { messageId: event.messageId }
              : {}),
          });
        }
        return;
      }
      case "thinking.delta": {
        const delta = typeof event.delta === "string" ? event.delta : "";
        if (delta) {
          this.emitUpdate({
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: delta },
            ...(typeof event.messageId === "string"
              ? { messageId: event.messageId }
              : {}),
          });
        }
        return;
      }
      case "question.requested": {
        const question = event.question as QuestionRequest | undefined;
        if (question) {
          await this.handleQuestion(question);
        }
        return;
      }
      case "question.resolved": {
        const callId = typeof event.callId === "string" ? event.callId : "";
        if (callId) {
          this.answeredQuestions.delete(callId);
        }
        return;
      }
      default:
        return;
    }
  }

  private emitUpdate(update: JsonObject): void {
    this.deps.notify(ACP_METHODS.update, {
      sessionId: this.deps.sessionId,
      update,
    });
  }

  private async applySnapshot(snapshot: SessionSnapshot): Promise<void> {
    this.snapshot = snapshot;
    this.emitToolUpdates(snapshot);
    this.answerQuestions(snapshot);
    for (const approval of snapshot.pendingApprovals) {
      if (!this.pendingApprovals.has(approval.id)) {
        this.pendingApprovals.add(approval.id);
        void this.resolveApproval(approval).catch((cause) => {
          this.deps.log(
            `approval failed: ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
          );
        });
      }
    }
    const phase = String(snapshot.phase ?? "idle");
    if (!this.active) {
      return;
    }
    if (phase === "idle") {
      this.finishPrompt("end_turn");
    } else if (phase === "cancelled") {
      this.finishPrompt("cancelled");
    } else if (phase === "failed") {
      this.finishPrompt("refusal");
    }
  }

  private emitToolUpdates(snapshot: SessionSnapshot): void {
    const entries = snapshot.entries ?? [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry.kind !== "tool") {
        continue;
      }
      const call = toolCallFromEntry(entry, index);
      if (!call) {
        continue;
      }
      const previousStatus = this.emittedToolCalls.get(call.toolCallId);
      if (previousStatus === undefined) {
        this.emittedToolCalls.set(call.toolCallId, call.status);
        this.emitUpdate({
          sessionUpdate: "tool_call",
          ...call,
        });
      } else if (
        previousStatus !== call.status &&
        (TOOL_STATUS_RANK[call.status] ?? 0) >
          (TOOL_STATUS_RANK[previousStatus] ?? 0)
      ) {
        this.emittedToolCalls.set(call.toolCallId, call.status);
        this.emitUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId: call.toolCallId,
          title: call.title,
          status: call.status,
        });
      }
    }
  }

  private answerQuestions(snapshot: SessionSnapshot): void {
    for (const question of snapshot.pendingQuestions ?? []) {
      void this.handleQuestion(question);
    }
  }

  /** A Ling `ask_user` call: show the client's form, or cancel so the run never blocks. */
  private async handleQuestion(question: QuestionRequest): Promise<void> {
    const callId = question.callId;
    if (!callId || this.answeredQuestions.has(callId)) {
      return;
    }
    this.answeredQuestions.add(callId);
    const client = this.client;
    if (!client) {
      return;
    }
    if (!this.deps.supportsFormElicitation() || !question.questions?.length) {
      this.cancelQuestion(
        callId,
        "Ling needs your input, but this chat cannot render the question form, so it was cancelled. Answer in the chat instead.",
      );
      return;
    }
    try {
      const response = await this.deps.requestElicitation(
        buildElicitationForm(this.deps.sessionId, question.questions),
      );
      if (!response || response.action !== "accept") {
        this.cancelQuestion(callId, null);
        return;
      }
      const answers = answersFromElicitation(
        question.questions,
        (response.content as Record<string, unknown> | undefined) ?? {},
      );
      await client.call(
        "question.answer",
        { callId, answers },
        20_000,
      );
    } catch (cause) {
      this.deps.log(
        `question failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      this.cancelQuestion(callId, null);
    } finally {
      this.answeredQuestions.delete(callId);
    }
  }

  private cancelQuestion(callId: string, notice: string | null): void {
    const client = this.client;
    if (!client) {
      return;
    }
    void client
      .call("question.answer", { callId, cancelled: true }, 10_000)
      .catch(() => undefined);
    if (notice) {
      this.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: notice },
      });
    }
  }

  private async resolveApproval(approval: ApprovalRequest): Promise<void> {
    const client = this.requireClient();
    const toolCall: AcpToolCall = {
      toolCallId: approval.id,
      title: [approval.tool, approval.action, approval.target]
        .filter(Boolean)
        .join(" "),
      kind: "other",
      status: "pending",
      ...(approval.reason
        ? {
            content: [
              {
                type: "content",
                content: { type: "text", text: approval.reason },
              },
            ],
          }
        : {}),
      ...(approval.arguments ? { rawInput: approval.arguments } : {}),
    };
    try {
      const outcome = await this.deps.requestPermission(
        this.deps.sessionId,
        toolCall,
        freshPermissionOptions(approval),
      );
      const selected =
        outcome &&
        typeof outcome === "object" &&
        (outcome as JsonObject).outcome &&
        typeof (outcome as JsonObject).outcome === "object"
          ? String(
              ((outcome as JsonObject).outcome as JsonObject).optionId ?? "",
            )
          : "";
      const approved = selected === "allow_once" || selected === "allow_always";
      const remember = selected === "allow_always";
      if (
        approved &&
        remember &&
        approval.allowAlways?.kind === "mode" &&
        approval.allowAlways.mode
      ) {
        const nextMode = approval.allowAlways.mode;
        await client
          .call("session.setMode", { mode: nextMode }, 20_000)
          .then(() => {
            if (isApprovalMode(nextMode)) {
              this.mode = nextMode;
            }
          })
          .catch(() => undefined);
      }
      await client.call(
        "approval.resolve",
        {
          approvalId: approval.id,
          effectDigest: approval.effectDigest,
          approved,
          remember,
        },
        20_000,
      );
    } finally {
      this.pendingApprovals.delete(approval.id);
    }
  }

  private finishPrompt(reason: StopReason): void {
    const resolve = this.promptDone;
    this.promptDone = null;
    if (resolve) {
      resolve(reason);
    }
  }
}

function isApprovalMode(value: string): value is ApprovalMode {
  return (
    value === "manual" ||
    value === "accept-write" ||
    value === "auto" ||
    value === "plan"
  );
}

function isEffort(value: string): value is Effort {
  return (
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
  );
}
