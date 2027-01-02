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
  BackgroundTask,
  ContextUsage,
  JsonObject,
  QuestionItem,
  QuestionRequest,
  SessionSnapshot,
  TimelineEntry,
  UiEvent,
} from "../types.js";
import {
  ACP_METHODS,
  type AcpPromptImage,
  type AcpToolCall,
  type ElicitationFormRequest,
  type ElicitationProperty,
  type ElicitationResponse,
  type PermissionOption,
  type StopReason,
} from "./protocol.js";
import {
  ACP_IMAGE_UNSUPPORTED_MESSAGE,
  cleanupAcpImages,
  saveAcpImages,
} from "./attachments.js";
import {
  buildAvailableCommands,
  formatCustomCommandPrompt,
  formatOmpContextReport,
  formatSkillPrompt,
  isCompactCommandName,
  isContextCommandName,
  isPlanCommandName,
  isRenameCommandName,
  locateSlashCommand,
  parseCommandsList,
  parseSkillsList,
  type CommandPayload,
  type CommandSummary,
  type SkillPayload,
  type SkillSummary,
} from "./commands.js";
import { findAcpSelection, initialAcpSelection } from "./models.js";
import {
  backgroundTaskMessageId,
  formatBackgroundCommandNotice,
  isBackgroundCommandTask,
  isTerminalBackgroundTaskStatus,
  parseBackgroundTask,
} from "./background-tasks.js";
import { hasOrcaContinuationContext } from "./orca-context.js";
import {
  traceEntryErrorMessage,
  traceEntryToChildUpdates,
} from "./child-updates.js";
import {
  isPlanToolName,
  planEntriesFromMarkdown,
  planTextFromTool,
} from "./plan.js";
import {
  isTerminalToolStatus,
  permissionToolCallFromApproval,
  toolCallFromEntry,
  toolCallIdForEntry,
  toolCallPayloadSignature,
  toolStatus,
  toolStatusRank,
} from "./tool-call.js";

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
    signal?: AbortSignal,
  ) => Promise<JsonObject | null>;
  /** Whether the client advertised ACP form elicitation when it initialized. */
  supportsFormElicitation: () => boolean;
  /** Sends an `elicitation/create` request to the client and awaits its answer. */
  requestElicitation: (
    form: ElicitationFormRequest,
    signal?: AbortSignal,
  ) => Promise<JsonObject | null>;
  /** Notifies the server that session config options changed after setModel. */
  configOptionsChanged?: (bridge: AcpSessionBridge) => void;
  log: (line: string) => void;
  /** Test seam; production spawns the Ling sidecar. */
  createClient?: () => SidecarLike;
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

type QuestionFormSurface = "acp" | "orca";

interface ElicitationField {
  key: string;
  question: QuestionItem;
  hasOptions: boolean;
  /** Choice value returned by the client -> original Ling option label. */
  optionValues: Map<string, string>;
  companionKey?: string;
}

interface BuiltElicitationForm {
  request: ElicitationFormRequest;
  fields: ElicitationField[];
}

function elicitationPropertyFor(
  question: QuestionItem,
  key: string,
  surface: QuestionFormSurface,
): {
  property: ElicitationProperty;
  optionValues: Map<string, string>;
  companionKey?: string;
} {
  const options = question.options ?? [];
  const title = question.question;
  const description = surface === "orca" ? undefined : question.header;
  if (options.length === 0) {
    return {
      property: {
        type: "string",
        title,
        ...(description ? { description } : {}),
        ...(surface === "orca" ? { minLength: 1 } : {}),
      },
      optionValues: new Map(),
    };
  }
  if (surface === "orca") {
    // Orca's generic ACP dialect does not enable free-form write-ins on choice
    // fields. Listing an "other" choice plus an optional <key>_other text
    // companion makes Orca pair a custom answer box with each choice question.
    // Opaque option values avoid colliding with Orca's "other" sentinel.
    const optionValues = new Map<string, string>();
    const choices = options.map((option, index) => {
      const value = `o${index + 1}`;
      optionValues.set(value, option.label);
      return {
        const: value,
        title: option.label,
        ...(option.description ? { description: option.description } : {}),
      };
    });
    const withOther = [...choices, { const: "other", title: "Other" }];
    const companionKey = `${key}_other`;
    return {
      property: question.multiSelect
        ? {
            type: "array",
            title,
            items: { anyOf: withOther },
          }
        : {
            type: "string",
            title,
            oneOf: withOther,
          },
      optionValues,
      companionKey,
    };
  }
  const choices = options.map((option) => ({
    const: option.label,
    title: option.label,
    ...(option.description ? { description: option.description } : {}),
  }));
  const optionValues = new Map(
    options.map((option) => [option.label, option.label]),
  );
  if (question.multiSelect) {
    return {
      property: {
        type: "array",
        title,
        ...(description ? { description } : {}),
        items: { enum: options.map((option) => option.label) },
      },
      optionValues,
    };
  }
  return {
    property: {
      type: "string",
      title,
      ...(description ? { description } : {}),
      oneOf: choices,
    },
    optionValues,
  };
}

/** Ling questions map onto one ACP form; the client draws one card per property. */
function buildElicitationForm(
  sessionId: string,
  callId: string,
  questions: QuestionItem[],
  surface: QuestionFormSurface,
): BuiltElicitationForm {
  const properties: Record<string, ElicitationProperty> = {};
  const required: string[] = [];
  const fields: ElicitationField[] = [];
  const usedKeys = new Set<string>();
  let fallbackIndex = 1;
  for (const question of questions) {
    if (!question.id) {
      continue;
    }
    let key = question.id;
    if (surface === "orca") {
      const collides = (candidate: string) =>
        usedKeys.has(candidate) || usedKeys.has(`${candidate}_other`);
      if (collides(key)) {
        do {
          key = `q${fallbackIndex}`;
          fallbackIndex += 1;
        } while (collides(key));
      }
    }
    usedKeys.add(key);
    const built = elicitationPropertyFor(question, key, surface);
    properties[key] = built.property;
    required.push(key);
    if (built.companionKey) {
      usedKeys.add(built.companionKey);
      properties[built.companionKey] = { type: "string", title: "Other" };
    }
    fields.push({
      key,
      question,
      hasOptions: (question.options ?? []).length > 0,
      optionValues: built.optionValues,
      ...(built.companionKey ? { companionKey: built.companionKey } : {}),
    });
  }
  return {
    request: {
      sessionId,
      ...(surface === "orca" ? { toolCallId: callId } : {}),
      mode: "form",
      message: "",
      requestedSchema: { properties, required },
    },
    fields,
  };
}

/** ACP form content back to Ling answers: option labels stay selected, typed text is custom. */
function answersFromElicitation(
  fields: ElicitationField[],
  content: Record<string, unknown>,
): Array<{ id: string; selected: string[]; custom?: string }> {
  return fields.map((field) => {
    const { key, question, hasOptions, optionValues, companionKey } = field;
    const selected: string[] = [];
    const selectedSet = new Set<string>();
    const customParts: string[] = [];
    const addCustom = (raw: string): void => {
      const trimmed = raw.trim();
      if (trimmed) {
        customParts.push(trimmed);
      }
    };
    for (const raw of [content[key]].flat()) {
      if (typeof raw !== "string") {
        continue;
      }
      if (!raw.trim()) {
        continue;
      }
      if (!hasOptions) {
        addCustom(raw);
        continue;
      }
      const mapped = optionValues.get(raw) ?? optionValues.get(raw.trim());
      if (mapped !== undefined) {
        if (!selectedSet.has(mapped)) {
          selectedSet.add(mapped);
          selected.push(mapped);
        }
      } else if (raw !== "other" && raw.trim() !== "other") {
        addCustom(raw);
      }
    }
    if (companionKey) {
      for (const raw of [content[companionKey]].flat()) {
        if (typeof raw === "string") {
          addCustom(raw);
        }
      }
    }
    return {
      id: question.id,
      selected,
      ...(customParts.length > 0 ? { custom: customParts.join(" ") } : {}),
    };
  });
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function usageUpdateFrom(
  usage: unknown,
): { used: number; size: number } | null {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) {
    return null;
  }
  const record = usage as ContextUsage;
  if (
    !nonNegativeSafeInteger(record.usedTokens) ||
    !nonNegativeSafeInteger(record.contextWindowTokens) ||
    record.contextWindowTokens < 1
  ) {
    return null;
  }
  return {
    used: record.usedTokens,
    size: record.contextWindowTokens,
  };
}

function assistantMessageIds(snapshot: SessionSnapshot): string[] {
  const ids: string[] = [];
  for (const entry of snapshot.entries ?? []) {
    if (entry.kind !== "message" || entry.message?.role !== "assistant") {
      continue;
    }
    const id = entry.message.id;
    if (typeof id === "string" && id) {
      ids.push(id);
    }
  }
  return ids;
}

function latestCompactionIdentity(snapshot: SessionSnapshot): string | null {
  let latest: string | null = null;
  for (const entry of snapshot.entries ?? []) {
    if (entry.kind !== "compaction") {
      continue;
    }
    const compaction = (entry as { compaction?: unknown }).compaction;
    if (!compaction || typeof compaction !== "object") {
      continue;
    }
    const record = compaction as Record<string, unknown>;
    const id = record.compactionId ?? record.id;
    if (typeof id === "string" && id) {
      latest = id;
    }
  }
  return latest;
}

interface CompactionTerminalResult {
  id: string;
  status: string;
  summary?: string;
  error?: string;
  reason?: string;
}

interface CompactWait {
  id: string;
  resolve: (result: CompactionTerminalResult) => void;
}

interface SkillLoadResult {
  ok: boolean;
  text?: string;
  notice?: string;
}

type OrcaChildTerminalState = "completed" | "failed" | "stopped";

interface OrcaChildState {
  id: string;
  label?: string;
  opened: boolean;
  background: boolean;
  terminal?: OrcaChildTerminalState;
  hasAssistantText: boolean;
  lastError?: string;
}

const MAX_PENDING_CHILD_TRACES = 200;

export const TOOL_OUTPUT_FLUSH_INTERVAL_MS = 80;
export const MAX_STREAMED_TOOL_OUTPUT_CHARS = 20_000;

/** One Ling sidecar process backing one ACP session. */
export class AcpSessionBridge {
  private readonly deps: BridgeDeps;
  private client: SidecarLike | null = null;
  private snapshot: SessionSnapshot | null = null;
  private promptDone: ((reason: StopReason) => void) | null = null;
  private active = false;
  private busy = false;
  private compacting = false;
  private compactWait: CompactWait | null = null;
  private readonly compactionTerminals = new Map<
    string,
    CompactionTerminalResult
  >();
  private lastSessionTitle: string | null = null;
  private suppressAutoTitle = false;
  private availableCommandsSignature: string | null = null;
  private skillNames = new Map<string, string>();
  private customCommandNames = new Map<string, string>();
  private skillsUnavailableLogged = false;
  private commandsUnavailableLogged = false;
  private disposed = false;
  private mode: ApprovalMode;
  private planMode = false;
  private effort: Effort;
  private effortExplicit = false;
  private model: ModelSelection;
  private readonly pendingApprovals = new Set<string>();
  private readonly approvalControllers = new Map<string, AbortController>();
  private readonly emittedToolCalls = new Map<
    string,
    {
      payload: AcpToolCall;
      statusRank: number;
      terminal: boolean;
      signature: string;
    }
  >();
  private readonly baselineToolCallIds = new Set<string>();
  private readonly emittedPlanToolCallIds = new Set<string>();
  private readonly orcaChildren = new Map<string, OrcaChildState>();
  private readonly subagentLabels = new Map<string, string>();
  private readonly subagentToolCalls = new Set<string>();
  private readonly backgroundChildByToolCall = new Map<string, string>();
  private readonly pendingSubagentTraces = new Map<string, JsonObject[]>();
  private readonly backgroundCommands = new Map<string, BackgroundTask>();
  private readonly notifiedBackgroundCommands = new Set<string>();
  private readonly seenTaskNotificationEntries = new Set<string>();
  private readonly pendingResumeBackgroundNotices = new Map<string, BackgroundTask>();
  private readonly toolOutputBuffers = new Map<string, string>();
  private readonly toolOutputTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly seenAssistantMessageIds = new Set<string>();
  private lastCompactionId: string | null = null;
  private lastUsageUpdate: { used: number; size: number } | null = null;
  private usageRequestSeq = 0;
  private usageUnavailable = false;
  private readonly answeredQuestions = new Set<string>();
  private readonly questionControllers = new Map<string, AbortController>();

  constructor(deps: BridgeDeps) {
    this.deps = deps;
    this.mode = deps.options.mode;
    this.effort = deps.options.effort;
    this.model = initialAcpSelection(deps.config, deps.options);
  }

  get approvalMode(): ApprovalMode {
    return this.mode;
  }

  get planModeEnabled(): boolean {
    return this.planMode;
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

  async start(
    startOptions: { resume?: boolean; reportUsage?: boolean } = {},
  ): Promise<void> {
    this.seenAssistantMessageIds.clear();
    this.lastCompactionId = null;
    this.lastUsageUpdate = null;
    this.usageRequestSeq += 1;
    this.usageUnavailable = false;
    this.busy = false;
    this.planMode = false;
    this.emittedPlanToolCallIds.clear();
    this.orcaChildren.clear();
    this.subagentLabels.clear();
    this.subagentToolCalls.clear();
    this.backgroundChildByToolCall.clear();
    this.pendingSubagentTraces.clear();
    this.backgroundCommands.clear();
    this.notifiedBackgroundCommands.clear();
    this.seenTaskNotificationEntries.clear();
    this.pendingResumeBackgroundNotices.clear();
    this.questionControllers.clear();
    this.compacting = false;
    this.compactWait = null;
    this.compactionTerminals.clear();
    this.lastSessionTitle = null;
    this.suppressAutoTitle = false;
    this.availableCommandsSignature = null;
    this.skillNames = new Map();
    this.customCommandNames = new Map();
    this.skillsUnavailableLogged = false;
    this.commandsUnavailableLogged = false;
    this.clearToolOutputState();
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
      if (startOptions.resume) {
        const snapshot = await client.call<SessionSnapshot>(
          "session.open",
          {
            sessionId: this.deps.sessionId,
            workspaceRoot: this.deps.cwd,
          },
          20_000,
        );
        this.snapshot = snapshot;
        this.seedToolBaseline(snapshot);
        this.seedBackgroundBaseline(snapshot);
        this.seedUsageBaseline(snapshot);
        const approvalMode =
          typeof snapshot.approvalMode === "string"
            ? snapshot.approvalMode
            : "";
        if (isApprovalMode(approvalMode)) {
          this.mode = approvalMode;
        }
        if (snapshot.planMode === true) {
          this.planMode = true;
        }
      } else {
        // Start from a clean conversation: ACP clients create one session per chat.
        await client.call(
          "session.new",
          { sessionId: this.deps.sessionId },
          20_000,
        );
      }
      this.client = client;
      if (startOptions.reportUsage !== false) {
        await this.announceSession();
      }
    } catch (error) {
      await client.close();
      if (
        startOptions.resume &&
        error instanceof Error &&
        /Unknown session/i.test(error.message)
      ) {
        throw new Error(
          `Ling session "${this.deps.sessionId}" was not found in this workspace. It may have been deleted, or it may be an older chat created before ACP session resume was supported (no saved Ling session ID). If it is an older chat, open it in Ling's VS Code/TUI history instead.`,
        );
      }
      throw error;
    }
  }

  async prompt(
    text: string,
    images: readonly AcpPromptImage[] = [],
    segments: readonly string[] = [],
  ): Promise<StopReason> {
    this.requireClient();
    if (this.active || this.compacting || this.busy) {
      throw new Error("prompt already in progress");
    }
    this.busy = true;
    try {
      await this.refreshAvailableCommands();
      const displayText = this.promptDisplayText(text, segments);
      const promptSegments = segments.length > 0 ? segments : [text];
      if (
        this.deps.surface === "orca" &&
        this.lastSessionTitle === null &&
        hasOrcaContinuationContext(promptSegments)
      ) {
        this.suppressAutoTitle = true;
      }
      const target = locateSlashCommand(
        text,
        promptSegments,
        (name) => this.isKnownSlashCommand(name),
      );
      if (target) {
        const { command, prefix } = target;
        if (isCompactCommandName(command.name)) {
          if (images.length > 0) {
            throw new Error("compact does not accept image attachments");
          }
          return await this.runCompactPrompt(command.args);
        }
        if (isRenameCommandName(command.name)) {
          if (images.length > 0) {
            throw new Error("rename does not accept image attachments");
          }
          return await this.runRenamePrompt(command.args);
        }
        if (isContextCommandName(command.name)) {
          if (images.length > 0) {
            throw new Error("context does not accept image attachments");
          }
          return await this.runContextPrompt();
        }
        if (isPlanCommandName(command.name)) {
          if (images.length > 0) {
            throw new Error("plan does not accept image attachments");
          }
          return await this.runPlanPrompt(
            command.args,
            prefix,
            displayText,
          );
        }
        const customCommandName = this.customCommandNames.get(
          command.name.toLowerCase(),
        );
        if (customCommandName) {
          const loaded = await this.loadExpandedCommand(
            customCommandName,
            command.args,
          );
          if (!loaded.ok || loaded.text === undefined) {
            if (loaded.notice) {
              this.emitAssistantNotice(loaded.notice);
            }
            return "refusal";
          }
          const expanded = prefix
            ? `${prefix}\n\n${loaded.text}`
            : loaded.text;
          return await this.sendPrompt(expanded, images, displayText);
        }
        const skillName = this.skillNames.get(command.name.toLowerCase());
        if (skillName) {
          const loaded = await this.loadExpandedSkill(
            skillName,
            command.args,
          );
          if (!loaded.ok || loaded.text === undefined) {
            if (loaded.notice) {
              this.emitAssistantNotice(loaded.notice);
            }
            return "refusal";
          }
          const expanded = prefix
            ? `${prefix}\n\n${loaded.text}`
            : loaded.text;
          return await this.sendPrompt(expanded, images, displayText);
        }
      }
      return await this.sendPrompt(text, images, displayText);
    } finally {
      this.busy = false;
    }
  }

  private promptDisplayText(
    text: string,
    segments: readonly string[],
  ): string {
    const parts = segments.length > 0 ? segments : [text];
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const part = parts[index];
      if (typeof part === "string" && part.trim()) {
        return part.trim();
      }
    }
    return text.trim();
  }

  private isKnownSlashCommand(name: string): boolean {
    return (
      isCompactCommandName(name) ||
      isRenameCommandName(name) ||
      isContextCommandName(name) ||
      isPlanCommandName(name) ||
      this.customCommandNames.has(name.toLowerCase()) ||
      this.skillNames.has(name.toLowerCase())
    );
  }

  private async setPlanMode(enabled: boolean): Promise<boolean> {
    const client = this.requireClient();
    try {
      await client.call(
        "session.setPlanMode",
        { planMode: enabled },
        20_000,
      );
      this.planMode = enabled;
      await this.refreshAvailableCommands();
      return true;
    } catch (cause) {
      this.emitAssistantNotice(
        `Unable to change plan mode: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      return false;
    }
  }

  private async runPlanPrompt(
    args: string,
    prefix: string,
    displayText: string,
  ): Promise<StopReason> {
    const task = args.trim();
    if (!task) {
      const next = !this.planMode;
      if (!(await this.setPlanMode(next))) {
        return "refusal";
      }
      this.emitAssistantNotice(
        next
          ? "Plan mode enabled. Describe the task or reference the technical design; send /plan again to exit."
          : "Plan mode disabled.",
      );
      return "end_turn";
    }
    if (!this.planMode && !(await this.setPlanMode(true))) {
      return "refusal";
    }
    const prompt = prefix ? `${prefix}\n\n${task}` : task;
    return await this.sendPrompt(prompt, [], displayText);
  }

  private async sendPrompt(
    text: string,
    images: readonly AcpPromptImage[],
    displayText?: string,
  ): Promise<StopReason> {
    const client = this.requireClient();
    if (images.length > 0 && this.model.supportsVision === false) {
      throw new Error(ACP_IMAGE_UNSUPPORTED_MESSAGE);
    }
    this.active = true;
    const done = new Promise<StopReason>((resolve) => {
      this.promptDone = resolve;
    });
    let createdPaths: string[] = [];
    try {
      const saved = await saveAcpImages(this.deps.cwd, images);
      createdPaths = saved.createdPaths;
      await client.call(
        "session.start",
        {
          prompt: text,
          workspaceRoot: this.deps.cwd,
          approvalMode: this.mode,
          reasoning: this.effort,
          attachments: saved.attachments,
          selections: [],
          activePaths: [],
          ...(displayText ? { displayText } : {}),
        },
        30_000,
      );
      return await done;
    } catch (error) {
      if (createdPaths.length > 0) {
        await cleanupAcpImages(this.deps.cwd, createdPaths);
      }
      throw error;
    } finally {
      this.active = false;
      this.promptDone = null;
    }
  }

  private emitAssistantNotice(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    this.emitUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: trimmed },
    });
  }

  private async loadExpandedCommand(
    name: string,
    args: string,
  ): Promise<SkillLoadResult> {
    const client = this.requireClient();
    let payload: CommandPayload | null = null;
    try {
      payload = await client.call<CommandPayload>(
        "commands.load",
        { workspaceRoot: this.deps.cwd, name },
        10_000,
      );
    } catch (cause) {
      return {
        ok: false,
        notice: `Unable to load command "${name}": ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      };
    }
    const formatted = formatCustomCommandPrompt(payload, args);
    if (formatted === null) {
      const message =
        payload && typeof payload.message === "string"
          ? payload.message.trim()
          : "";
      return {
        ok: false,
        notice: message || `Command "${name}" is unavailable.`,
      };
    }
    return { ok: true, text: formatted };
  }

  private async loadExpandedSkill(
    name: string,
    args: string,
  ): Promise<SkillLoadResult> {
    const client = this.requireClient();
    let payload: SkillPayload | null = null;
    try {
      payload = await client.call<SkillPayload>(
        "skills.load",
        { workspaceRoot: this.deps.cwd, name },
        10_000,
      );
    } catch (cause) {
      return {
        ok: false,
        notice: `Unable to load skill "${name}": ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      };
    }
    const formatted = formatSkillPrompt(payload, args);
    if (formatted === null) {
      const message =
        payload && typeof payload.message === "string"
          ? payload.message.trim()
          : "";
      return {
        ok: false,
        notice: message || `Skill "${name}" is unavailable.`,
      };
    }
    if (payload?.user_invocable === false) {
      return {
        ok: false,
        notice: `Skill "${name}" is not user-invocable.`,
      };
    }
    return { ok: true, text: formatted };
  }

  private async runRenamePrompt(title: string): Promise<StopReason> {
    const trimmed = title.trim();
    if (!trimmed) {
      this.emitAssistantNotice("Usage: /rename <title>");
      return "refusal";
    }
    const client = this.requireClient();
    try {
      const response = await client.call<JsonObject>(
        "session.rename",
        { title: trimmed },
        10_000,
      );
      const applied =
        typeof response?.title === "string"
          ? response.title.trim()
          : "";
      if (!applied) {
        this.emitAssistantNotice("Rename failed: no title was returned.");
        return "refusal";
      }
      this.suppressAutoTitle = false;
      this.emitTitle(applied);
      this.emitAssistantNotice(`Renamed to "${applied}".`);
      return "end_turn";
    } catch (cause) {
      this.emitAssistantNotice(
        `Rename failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      return "refusal";
    }
  }

  private async runContextPrompt(): Promise<StopReason> {
    const client = this.requireClient();
    try {
      const raw = await client.call<JsonObject>(
        "session.contextBreakdown",
        {},
        10_000,
      );
      const report = formatOmpContextReport(raw);
      if (!report) {
        this.emitAssistantNotice("Context usage is unavailable.");
        return "refusal";
      }
      this.emitAssistantNotice(report);
      return "end_turn";
    } catch (cause) {
      this.emitAssistantNotice(
        `Context breakdown failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      return "refusal";
    }
  }

  private async runCompactPrompt(instructions: string): Promise<StopReason> {
    const client = this.requireClient();
    this.compacting = true;
    try {
      let response: JsonObject;
      try {
        response = await client.call<JsonObject>(
          "session.compact",
          instructions ? { instructions } : {},
          20_000,
        );
      } catch (cause) {
        this.emitAssistantNotice(
          `Compaction failed: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
        return "refusal";
      }
      if (!response || response.accepted !== true) {
        const reason =
          typeof response?.reason === "string" ? response.reason : "";
        this.emitAssistantNotice(
          reason === "no_session" || reason === "nothing_to_compact"
            ? "Nothing to compact."
            : "Compaction was not started.",
        );
        return "end_turn";
      }
      const id =
        typeof response.compactionId === "string"
          ? response.compactionId
          : "";
      if (!id) {
        this.emitAssistantNotice(
          "Compaction failed: missing compaction id.",
        );
        return "refusal";
      }
      const terminal = await new Promise<CompactionTerminalResult>(
        (resolve) => {
          this.compactWait = { id, resolve };
          const early = this.compactionTerminals.get(id);
          if (early) {
            this.compactionTerminals.delete(id);
            this.compactWait = null;
            resolve(early);
          }
        },
      );
      return this.finishCompactPrompt(terminal);
    } finally {
      this.compactWait = null;
      this.compacting = false;
    }
  }

  private finishCompactPrompt(
    terminal: CompactionTerminalResult,
  ): StopReason {
    switch (terminal.status) {
      case "completed":
        this.emitAssistantNotice("Context compacted.");
        return "end_turn";
      case "skipped":
        this.emitAssistantNotice("Nothing to compact.");
        return "end_turn";
      case "failed": {
        const detail = terminal.error?.trim();
        this.emitAssistantNotice(
          detail ? `Compaction failed: ${detail}` : "Compaction failed.",
        );
        return "refusal";
      }
      case "cancelled":
        return "cancelled";
      default:
        this.emitAssistantNotice(
          "Compaction ended without a result.",
        );
        return "refusal";
    }
  }

  async cancel(): Promise<void> {
    this.abortApprovalRequests();
    this.abortQuestionRequests();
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

  private abortApprovalRequests(): void {
    for (const controller of this.approvalControllers.values()) {
      controller.abort();
    }
    this.approvalControllers.clear();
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
    if (this.active || this.busy) {
      throw new Error("Cannot switch model while a run is active");
    }
    if (this.compacting) {
      throw new Error(
        "Cannot switch model while a compaction is in progress",
      );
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
        ...(selection.supportsVision !== undefined
          ? { supportsVision: selection.supportsVision }
          : {}),
      },
      20_000,
    );
    this.model = selection;
    if (!this.effortExplicit && selection.effort !== this.effort) {
      this.effort = selection.effort;
      this.deps.configOptionsChanged?.(this);
    }
    await this.reportUsage();
  }

  /** Query the sidecar and emit an ACP usage_update when valid data exists. */
  async reportUsage(): Promise<void> {
    const client = this.client;
    if (!client || this.disposed) {
      return;
    }
    const requestSeq = ++this.usageRequestSeq;
    let raw: unknown;
    try {
      raw = await client.call<ContextUsage>(
        "session.contextUsage",
        {},
        10_000,
      );
    } catch (cause) {
      if (!this.disposed && !this.usageUnavailable) {
        this.usageUnavailable = true;
        this.deps.log(
          `context usage unavailable: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
      return;
    }
    if (this.disposed || requestSeq !== this.usageRequestSeq) {
      return;
    }
    this.usageUnavailable = false;
    const update = usageUpdateFrom(raw);
    if (!update) {
      return;
    }
    if (
      this.lastUsageUpdate &&
      this.lastUsageUpdate.used === update.used &&
      this.lastUsageUpdate.size === update.size
    ) {
      return;
    }
    this.lastUsageUpdate = update;
    try {
      this.emitUpdate({
        sessionUpdate: "usage_update",
        used: update.used,
        size: update.size,
      });
    } catch (cause) {
      if (!this.disposed) {
        this.deps.log(
          `context usage update failed: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.abortApprovalRequests();
    this.abortQuestionRequests();
    this.clearToolOutputState();
    const client = this.client;
    this.client = null;
    if (client) {
      await client.close().catch(() => undefined);
    }
    if (this.promptDone) {
      this.promptDone("cancelled");
      this.promptDone = null;
    }
    if (this.compactWait) {
      const waiting = this.compactWait;
      this.compactWait = null;
      waiting.resolve({ id: waiting.id, status: "cancelled" });
    }
    this.compacting = false;
  }

  /** Release a live parent session without deleting its persisted history. */
  async closeSession(): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (this.active || this.compacting || this.busy) {
      await this.cancel().catch(() => undefined);
    }
    await this.dispose();
  }

  async deleteSession(): Promise<void> {
    const client = this.client;
    if (!client || this.disposed) {
      await this.dispose();
      return;
    }
    if (this.active || this.compacting || this.busy) {
      await this.cancel().catch(() => undefined);
    }
    try {
      await client.call(
        "session.delete",
        { sessionId: this.deps.sessionId },
        20_000,
      );
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : String(cause);
      if (!/Unknown session/i.test(message) && !/code -32004/.test(message)) {
        await this.dispose();
        throw cause;
      }
    }
    await this.dispose();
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
      case "compaction.update": {
        const compaction = event.compaction as JsonObject | undefined;
        if (compaction) {
          await this.handleCompactionUpdate(compaction);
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
          this.questionControllers.get(callId)?.abort();
        }
        return;
      }
      case "tool.output": {
        const toolCallId =
          typeof event.toolCallId === "string" ? event.toolCallId : "";
        if (!toolCallId) {
          return;
        }
        const stdout =
          typeof event.stdout === "string" ? event.stdout : "";
        const stderr =
          typeof event.stderr === "string" ? event.stderr : "";
        if (!stdout && !stderr) {
          return;
        }
        this.bufferToolOutput(toolCallId, stdout + stderr);
        return;
      }
      case "subagent.trace": {
        this.handleSubagentTraceEvent(event);
        return;
      }
      case "background.updated": {
        const task = isJsonObject(event.task) ? event.task : undefined;
        if (task) {
          this.handleBackgroundTaskEvent(task);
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

  /** Emit session metadata after the ACP client has registered the session. */
  async announceSession(): Promise<void> {
    if (this.disposed || !this.client) {
      return;
    }
    const title = this.snapshot?.title;
    if (typeof title === "string") {
      this.emitTitle(title);
    }
    await this.refreshAvailableCommands();
    await this.reportUsage();
    this.flushPendingBackgroundNotices();
  }

  async refreshAvailableCommands(): Promise<void> {
    const client = this.client;
    if (!client || this.disposed) {
      return;
    }
    let skills: SkillSummary[] = [];
    try {
      const result = await client.call<JsonObject>(
        "skills.list",
        { workspaceRoot: this.deps.cwd },
        10_000,
      );
      if (this.disposed) {
        return;
      }
      skills = parseSkillsList(result);
      this.skillsUnavailableLogged = false;
    } catch (cause) {
      if (!this.disposed && !this.skillsUnavailableLogged) {
        this.skillsUnavailableLogged = true;
        this.deps.log(
          `skills unavailable: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
      skills = [];
    }
    let customCommands: CommandSummary[] = [];
    try {
      const result = await client.call<JsonObject>(
        "commands.list",
        { workspaceRoot: this.deps.cwd },
        10_000,
      );
      if (this.disposed) {
        return;
      }
      customCommands = parseCommandsList(result);
      this.commandsUnavailableLogged = false;
    } catch (cause) {
      if (!this.disposed && !this.commandsUnavailableLogged) {
        this.commandsUnavailableLogged = true;
        this.deps.log(
          `custom commands unavailable: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
      customCommands = [];
    }
    if (this.disposed) {
      return;
    }
    const { commands, skillNames, commandNames } = buildAvailableCommands(
      skills,
      {
        planMode: this.planMode,
        commands: customCommands,
      },
    );
    this.skillNames = skillNames;
    this.customCommandNames = commandNames;
    const signature = JSON.stringify(commands);
    if (signature === this.availableCommandsSignature) {
      return;
    }
    this.availableCommandsSignature = signature;
    this.emitUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands: commands,
    });
  }

  private emitTitle(title: unknown): void {
    if (typeof title !== "string") {
      return;
    }
    const normalized = title.replace(/\s+/g, " ").trim();
    if (!normalized || normalized === this.lastSessionTitle) {
      return;
    }
    this.lastSessionTitle = normalized;
    this.emitUpdate({
      sessionUpdate: "session_info_update",
      title: normalized,
    });
  }

  private async handleCompactionUpdate(
    compaction: JsonObject,
  ): Promise<void> {
    const id =
      typeof compaction.compactionId === "string"
        ? compaction.compactionId
        : "";
    const status =
      typeof compaction.status === "string" ? compaction.status : "";
    if (!id || !status) {
      return;
    }
    const summary =
      typeof compaction.summary === "string" ? compaction.summary : "";
    const error =
      typeof compaction.error === "string"
        ? compaction.error.trim()
        : "";
    const reason =
      typeof compaction.reason === "string" ? compaction.reason : "";
    if (
      status === "in_progress" ||
      status === "completed" ||
      status === "failed" ||
      status === "cancelled"
    ) {
      const update: JsonObject = {
        sessionUpdate: "compaction_update",
        compactionId: id,
        status,
      };
      if (status === "completed" && summary.trim()) {
        update.summary = [{ type: "text", text: summary }];
      }
      if (status === "failed") {
        update.error = error || "Compaction failed";
      }
      this.emitUpdate(update);
    }
    if (status === "completed") {
      await this.reportUsage();
    }
    if (
      status === "completed" ||
      status === "failed" ||
      status === "cancelled" ||
      status === "skipped"
    ) {
      const terminal: CompactionTerminalResult = {
        id,
        status,
        ...(summary ? { summary } : {}),
        ...(error ? { error } : {}),
        ...(reason ? { reason } : {}),
      };
      if (this.compactWait && this.compactWait.id === id) {
        const waiting = this.compactWait;
        this.compactWait = null;
        waiting.resolve(terminal);
      } else {
        this.compactionTerminals.set(id, terminal);
        if (this.compactionTerminals.size > 32) {
          const oldest = this.compactionTerminals.keys().next().value;
          if (typeof oldest === "string") {
            this.compactionTerminals.delete(oldest);
          }
        }
      }
    }
  }

  private absorbSuppressedAutoTitle(title: unknown): boolean {
    if (!this.suppressAutoTitle) {
      return false;
    }
    if (typeof title !== "string") {
      return false;
    }
    const normalized = title.replace(/\s+/g, " ").trim();
    if (!normalized) {
      return false;
    }
    this.lastSessionTitle = normalized;
    this.suppressAutoTitle = false;
    return true;
  }

  private async applySnapshot(snapshot: SessionSnapshot): Promise<void> {
    this.snapshot = snapshot;
    if (!this.absorbSuppressedAutoTitle(snapshot.title)) {
      this.emitTitle(snapshot.title);
    }
    let shouldRefreshUsage = false;
    if (this.client !== null) {
      const compactionId = latestCompactionIdentity(snapshot);
      if (compactionId !== this.lastCompactionId) {
        this.lastCompactionId = compactionId;
        if (compactionId !== null) {
          shouldRefreshUsage = true;
        }
      }
      if (this.trackNewAssistantMessages(snapshot)) {
        shouldRefreshUsage = true;
      }
    }
    this.emitToolUpdates(snapshot);
    this.recordSubagentToolStates(snapshot);
    this.emitPlanUpdates(snapshot);
    this.reconcileBackgroundTasks(snapshot);
    this.answerQuestions(snapshot);
    const pendingApprovalIds = new Set(
      (snapshot.pendingApprovals ?? []).map((approval) => approval.id),
    );
    for (const [approvalId, controller] of this.approvalControllers) {
      if (!pendingApprovalIds.has(approvalId)) {
        this.approvalControllers.delete(approvalId);
        controller.abort();
      }
    }
    for (const approval of snapshot.pendingApprovals ?? []) {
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
    const terminal =
      phase === "idle" || phase === "cancelled" || phase === "failed";
    if (
      this.client !== null &&
      (shouldRefreshUsage || (this.active && terminal))
    ) {
      await this.reportUsage();
    }
    if (!this.active) {
      return;
    }
    if (phase === "idle") {
      this.finishPrompt("end_turn");
    } else if (phase === "cancelled") {
      this.finishPrompt("cancelled");
    } else if (phase === "failed") {
      const error =
        typeof snapshot.error === "string" ? snapshot.error.trim() : "";
      if (error && this.promptDone) {
        this.emitUpdate({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: error },
        });
      }
      this.finishPrompt("refusal");
    }
  }

  private seedUsageBaseline(snapshot: SessionSnapshot): void {
    for (const id of assistantMessageIds(snapshot)) {
      this.seenAssistantMessageIds.add(id);
    }
    this.lastCompactionId = latestCompactionIdentity(snapshot);
  }

  private trackNewAssistantMessages(snapshot: SessionSnapshot): boolean {
    let found = false;
    for (const id of assistantMessageIds(snapshot)) {
      if (this.seenAssistantMessageIds.has(id)) {
        continue;
      }
      this.seenAssistantMessageIds.add(id);
      found = true;
    }
    return found;
  }

  private clearToolOutputState(): void {
    for (const timer of this.toolOutputTimers.values()) {
      clearTimeout(timer);
    }
    this.toolOutputTimers.clear();
    this.toolOutputBuffers.clear();
  }

  private clearToolOutput(toolCallId: string): void {
    const timer = this.toolOutputTimers.get(toolCallId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.toolOutputTimers.delete(toolCallId);
    }
    this.toolOutputBuffers.delete(toolCallId);
  }

  private bufferToolOutput(toolCallId: string, delta: string): void {
    if (this.disposed || !delta) {
      return;
    }
    if (this.baselineToolCallIds.has(toolCallId)) {
      return;
    }
    const existing = this.emittedToolCalls.get(toolCallId);
    if (existing?.terminal) {
      return;
    }
    const combined =
      (this.toolOutputBuffers.get(toolCallId) ?? "") + delta;
    const bounded =
      combined.length > MAX_STREAMED_TOOL_OUTPUT_CHARS
        ? combined.slice(
            combined.length - MAX_STREAMED_TOOL_OUTPUT_CHARS,
          )
        : combined;
    this.toolOutputBuffers.set(toolCallId, bounded);
    if (!this.toolOutputTimers.has(toolCallId)) {
      const timer = setTimeout(() => {
        this.toolOutputTimers.delete(toolCallId);
        this.flushToolOutput(toolCallId);
      }, TOOL_OUTPUT_FLUSH_INTERVAL_MS);
      timer.unref?.();
      this.toolOutputTimers.set(toolCallId, timer);
    }
  }

  private flushToolOutput(toolCallId: string): void {
    if (this.disposed) {
      return;
    }
    const text = this.toolOutputBuffers.get(toolCallId);
    if (!text) {
      return;
    }
    const existing = this.emittedToolCalls.get(toolCallId);
    if (!existing || existing.terminal) {
      return;
    }
    const payload: AcpToolCall = {
      ...existing.payload,
      content: [
        {
          type: "content",
          content: { type: "text", text },
        },
      ],
    };
    const signature = toolCallPayloadSignature(payload);
    if (signature === existing.signature) {
      return;
    }
    existing.payload = payload;
    existing.signature = signature;
    this.emitUpdate({
      sessionUpdate: "tool_call_update",
      ...payload,
      toolCallId,
    });
  }

  async closeChildSession(childId: string): Promise<boolean> {
    const id = childId.trim();
    if (!id) {
      return false;
    }
    const client = this.client;
    if (!client) {
      return false;
    }
    let response: JsonObject = {};
    try {
      response = await client.call<JsonObject>(
        "subagent.stop",
        { childId: id },
        20_000,
      );
    } catch (cause) {
      this.deps.log(
        `subagent stop failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      return false;
    }
    if (response.stopped !== true) {
      return false;
    }
    const task = isJsonObject(response.task) ? response.task : undefined;
    const targetId =
      nonEmptyString(task?.id) ??
      this.backgroundChildByToolCall.get(id) ??
      id;
    const child =
      this.orcaChildren.get(targetId) ?? this.orcaChildren.get(id);
    if (child) {
      if (child.background && !child.opened && !child.terminal) {
        this.openChild(child, child.label);
      }
      if (child.opened) {
        this.finishChild(child, "stopped");
      } else if (!child.terminal) {
        child.terminal = "stopped";
      }
    }
    return true;
  }

  private emitChildNotification(params: JsonObject): void {
    if (this.deps.surface !== "orca" || this.disposed) {
      return;
    }
    this.deps.notify("orca/session/child_update", {
      rootSessionId: this.deps.sessionId,
      parentSessionId: this.deps.sessionId,
      ...params,
    });
  }

  private ensureChild(
    id: string,
    label?: string,
    background = false,
  ): OrcaChildState {
    let child = this.orcaChildren.get(id);
    if (!child) {
      child = {
        id,
        label: label ?? this.subagentLabels.get(id),
        opened: false,
        background,
        hasAssistantText: false,
      };
      this.orcaChildren.set(id, child);
    } else {
      if (label && !child.label) {
        child.label = label;
      }
      if (background) {
        child.background = true;
      }
    }
    return child;
  }

  private openChild(child: OrcaChildState, label?: string): void {
    if (child.opened || child.terminal) {
      return;
    }
    const resolved = label ?? child.label;
    if (resolved && !child.label) {
      child.label = resolved;
    }
    this.emitChildNotification({
      childSessionId: child.id,
      ...(resolved ? { label: resolved } : {}),
      type: "status",
      state: "running",
      started: true,
    });
    child.opened = true;
  }

  private finishChild(
    child: OrcaChildState,
    state: OrcaChildTerminalState,
    error?: string,
  ): void {
    if (child.terminal) {
      return;
    }
    this.emitChildNotification({
      childSessionId: child.id,
      ...(child.label ? { label: child.label } : {}),
      type: "status",
      state,
      ...(error ? { error } : {}),
    });
    child.terminal = state;
  }

  private emitChildUpdate(child: OrcaChildState, update: JsonObject): void {
    if (child.terminal) {
      return;
    }
    this.emitChildNotification({
      childSessionId: child.id,
      type: "update",
      update,
    });
    if (
      update.sessionUpdate === "agent_message_chunk" &&
      isJsonObject(update.content) &&
      typeof update.content.text === "string" &&
      update.content.text.length > 0
    ) {
      child.hasAssistantText = true;
    }
  }

  private emitChildTraceEntry(child: OrcaChildState, entry: JsonObject): void {
    if (child.terminal) {
      return;
    }
    if (entry.kind === "error") {
      const message = traceEntryErrorMessage(entry);
      if (message) {
        child.lastError = message;
      }
      return;
    }
    if (child.background && !child.opened) {
      this.openChild(child, child.label);
    }
    for (const update of traceEntryToChildUpdates(child.id, entry)) {
      this.emitChildUpdate(child, update);
    }
  }

  private handleSubagentTraceEvent(event: UiEvent): void {
    if (this.deps.surface !== "orca") {
      return;
    }
    const callId =
      typeof event.callId === "string" ? event.callId.trim() : "";
    const entry = isJsonObject(event.entry) ? event.entry : undefined;
    if (!callId || !entry) {
      return;
    }
    const backgroundChildId = this.backgroundChildByToolCall.get(callId);
    if (backgroundChildId) {
      const child =
        this.orcaChildren.get(backgroundChildId) ??
        this.ensureChild(
          backgroundChildId,
          this.subagentLabels.get(backgroundChildId),
          true,
        );
      this.emitChildTraceEntry(child, entry);
      return;
    }
    if (!this.subagentToolCalls.has(callId)) {
      const pending = this.pendingSubagentTraces.get(callId) ?? [];
      if (pending.length < MAX_PENDING_CHILD_TRACES) {
        pending.push(entry);
      }
      this.pendingSubagentTraces.set(callId, pending);
      return;
    }
    const child = this.ensureChild(callId);
    this.emitChildTraceEntry(child, entry);
  }

  private recordBackgroundCommand(task: BackgroundTask): void {
    const existing = this.backgroundCommands.get(task.id);
    this.backgroundCommands.set(task.id, { ...existing, ...task, id: task.id });
  }

  private emitBackgroundNotice(task: BackgroundTask): void {
    if (this.deps.surface !== "orca" || this.disposed) {
      return;
    }
    const id = nonEmptyString(task.id);
    if (!id) {
      return;
    }
    this.emitUpdate({
      sessionUpdate: "agent_message_chunk",
      messageId: backgroundTaskMessageId(id),
      content: { type: "text", text: formatBackgroundCommandNotice(task) },
    });
  }

  private notifyBackgroundCommand(task: BackgroundTask): void {
    if (this.deps.surface !== "orca" || this.disposed) {
      return;
    }
    const id = nonEmptyString(task.id);
    if (!id || this.notifiedBackgroundCommands.has(id)) {
      return;
    }
    this.notifiedBackgroundCommands.add(id);
    const existing = this.backgroundCommands.get(id);
    const merged = { ...existing, ...task, id };
    this.backgroundCommands.set(id, merged);
    if (this.client === null) {
      this.pendingResumeBackgroundNotices.set(id, merged);
      return;
    }
    this.emitBackgroundNotice(merged);
  }

  private flushPendingBackgroundNotices(): void {
    if (this.deps.surface !== "orca" || this.disposed) {
      this.pendingResumeBackgroundNotices.clear();
      return;
    }
    for (const task of this.pendingResumeBackgroundNotices.values()) {
      this.emitBackgroundNotice(task);
    }
    this.pendingResumeBackgroundNotices.clear();
  }

  private seedBackgroundBaseline(snapshot: SessionSnapshot): void {
    if (this.deps.surface !== "orca") {
      return;
    }
    const entries = snapshot.entries ?? [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry.kind !== "task-notification") {
        continue;
      }
      this.seenTaskNotificationEntries.add(
        taskNotificationEntryKey(entry, index),
      );
      for (const raw of taskNotificationTasks(entry)) {
        const task = parseBackgroundTask(raw);
        if (!task || !isBackgroundCommandTask(task)) {
          continue;
        }
        this.recordBackgroundCommand(task);
        this.notifiedBackgroundCommands.add(task.id);
      }
    }
    for (const raw of snapshot.backgroundTasks ?? []) {
      const task = parseBackgroundTask(raw);
      if (!task || !isBackgroundCommandTask(task)) {
        continue;
      }
      this.recordBackgroundCommand(task);
      if (
        isTerminalBackgroundTaskStatus(task.status) &&
        !this.notifiedBackgroundCommands.has(task.id)
      ) {
        this.notifiedBackgroundCommands.add(task.id);
        this.pendingResumeBackgroundNotices.set(task.id, task);
      }
    }
  }

  private reconcileBackgroundTasks(snapshot: SessionSnapshot): void {
    if (this.deps.surface !== "orca") {
      return;
    }
    const entries = snapshot.entries ?? [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry.kind !== "task-notification") {
        continue;
      }
      const key = taskNotificationEntryKey(entry, index);
      if (this.seenTaskNotificationEntries.has(key)) {
        continue;
      }
      this.seenTaskNotificationEntries.add(key);
      for (const raw of taskNotificationTasks(entry)) {
        const task = parseBackgroundTask(raw);
        if (!task || !isBackgroundCommandTask(task)) {
          continue;
        }
        this.recordBackgroundCommand(task);
        if (isTerminalBackgroundTaskStatus(task.status)) {
          this.notifyBackgroundCommand(task);
        }
      }
    }
    for (const raw of snapshot.backgroundTasks ?? []) {
      const task = parseBackgroundTask(raw);
      if (!task || !isBackgroundCommandTask(task)) {
        continue;
      }
      this.recordBackgroundCommand(task);
      if (isTerminalBackgroundTaskStatus(task.status)) {
        this.notifyBackgroundCommand(task);
      }
    }
  }

  private handleBackgroundTaskEvent(task: JsonObject): void {
    if (this.deps.surface !== "orca") {
      return;
    }
    const parsed = parseBackgroundTask(task);
    if (parsed && isBackgroundCommandTask(parsed)) {
      this.recordBackgroundCommand(parsed);
      if (isTerminalBackgroundTaskStatus(parsed.status)) {
        this.notifyBackgroundCommand(
          this.backgroundCommands.get(parsed.id) ?? parsed,
        );
      }
      return;
    }
    if (!parsed || parsed.kind !== "subagent") {
      return;
    }
    const taskId = nonEmptyString(task.id);
    if (!taskId) {
      return;
    }
    const toolCallId = nonEmptyString(task.toolCallId);
    const label = nonEmptyString(task.description);
    if (toolCallId) {
      this.backgroundChildByToolCall.set(toolCallId, taskId);
      if (label) {
        this.subagentLabels.set(toolCallId, label);
      }
    }
    this.backgroundChildByToolCall.set(taskId, taskId);
    const child = this.ensureChild(taskId, label, true);
    const status = nonEmptyString(task.status) ?? "";
    if (status === "pending" || status === "running") {
      this.openChild(child, label);
      return;
    }
    this.openChild(child, label);
    if (child.terminal) {
      return;
    }
    if (status === "completed") {
      const summary = nonEmptyString(task.summary);
      if (summary && !child.hasAssistantText) {
        this.emitChildUpdate(child, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: summary },
        });
      }
      this.finishChild(child, "completed");
      return;
    }
    if (status === "failed") {
      const error =
        nonEmptyString(task.error) ??
        child.lastError ??
        "The subagent failed.";
      this.finishChild(child, "failed", error);
      return;
    }
    if (status === "cancelled" || status === "interrupted") {
      this.finishChild(child, "stopped");
    }
  }

  private recordSubagentToolStates(snapshot: SessionSnapshot): void {
    if (this.deps.surface !== "orca") {
      return;
    }
    const entries = snapshot.entries ?? [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (
        entry.kind !== "tool" ||
        !entry.tool ||
        entry.tool.name !== "spawn_subagent"
      ) {
        continue;
      }
      const toolCallId = toolCallIdForEntry(entry, index);
      if (this.baselineToolCallIds.has(toolCallId)) {
        continue;
      }
      const args = isJsonObject(entry.tool.arguments)
        ? entry.tool.arguments
        : undefined;
      const detail = isJsonObject(entry.tool.detail)
        ? entry.tool.detail
        : undefined;
      const label =
        nonEmptyString(args?.description) ??
        nonEmptyString(detail?.description);
      if (label) {
        this.subagentLabels.set(toolCallId, label);
        const child = this.orcaChildren.get(toolCallId);
        if (child && !child.label) {
          child.label = label;
        }
      }
      if (!this.subagentToolCalls.has(toolCallId)) {
        this.subagentToolCalls.add(toolCallId);
        const pending = this.pendingSubagentTraces.get(toolCallId);
        if (pending) {
          this.pendingSubagentTraces.delete(toolCallId);
          const child = this.ensureChild(toolCallId, label);
          for (const traceEntry of pending) {
            this.emitChildTraceEntry(child, traceEntry);
          }
        }
      }
    }
  }

  private seedToolBaseline(snapshot: SessionSnapshot): void {
    const entries = snapshot.entries ?? [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry.kind !== "tool" || !entry.tool) {
        continue;
      }
      this.baselineToolCallIds.add(toolCallIdForEntry(entry, index));
    }
  }

  private emitPlanUpdates(snapshot: SessionSnapshot): void {
    if (this.deps.surface !== "orca") {
      return;
    }
    const entries = snapshot.entries ?? [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry.kind !== "tool" || !entry.tool) {
        continue;
      }
      const toolCallId = toolCallIdForEntry(entry, index);
      if (
        this.baselineToolCallIds.has(toolCallId) ||
        this.emittedPlanToolCallIds.has(toolCallId)
      ) {
        continue;
      }
      if (!isPlanToolName(entry.tool.name ?? "")) {
        continue;
      }
      const status = toolStatus(entry);
      if (status === "failed") {
        this.emittedPlanToolCallIds.add(toolCallId);
        continue;
      }
      if (status !== "completed") {
        continue;
      }
      const text = planTextFromTool(entry);
      const planEntries = text ? planEntriesFromMarkdown(text) : [];
      this.emittedPlanToolCallIds.add(toolCallId);
      if (planEntries.length === 0) {
        continue;
      }
      this.emitUpdate({
        sessionUpdate: "plan",
        entries: planEntries,
      });
    }
  }

  private emitToolUpdates(snapshot: SessionSnapshot): void {
    const entries = snapshot.entries ?? [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry.kind !== "tool" || !entry.tool) {
        continue;
      }
      const toolCallId = toolCallIdForEntry(entry, index);
      if (this.baselineToolCallIds.has(toolCallId)) {
        continue;
      }
      const existing = this.emittedToolCalls.get(toolCallId);
      if (existing?.terminal) {
        continue;
      }
      const call = toolCallFromEntry(entry, index, this.deps.surface);
      if (!call) {
        continue;
      }
      const incomingRank = toolStatusRank(call.status);
      if (!existing) {
        const terminal = isTerminalToolStatus(call.status);
        const buffered = terminal
          ? undefined
          : this.toolOutputBuffers.get(toolCallId);
        const payload: AcpToolCall =
          buffered && call.content === undefined
            ? {
                ...call,
                content: [
                  {
                    type: "content",
                    content: { type: "text", text: buffered },
                  },
                ],
              }
            : call;
        if (terminal) {
          this.clearToolOutput(toolCallId);
        }
        this.emittedToolCalls.set(toolCallId, {
          payload,
          statusRank: incomingRank,
          terminal,
          signature: toolCallPayloadSignature(payload),
        });
        this.emitUpdate({
          sessionUpdate: "tool_call",
          ...payload,
        });
        continue;
      }
      if (incomingRank < existing.statusRank) {
        continue;
      }
      const terminal = isTerminalToolStatus(call.status);
      const merged: AcpToolCall = {
        ...existing.payload,
        ...call,
        status: call.status,
      };
      if (
        terminal &&
        call.content === undefined &&
        existing.payload.content !== undefined
      ) {
        merged.content = [
          {
            type: "content",
            content: { type: "text", text: "" },
          },
        ];
      }
      const signature = toolCallPayloadSignature(merged);
      if (signature === existing.signature) {
        continue;
      }
      if (terminal) {
        this.clearToolOutput(toolCallId);
      }
      this.emittedToolCalls.set(toolCallId, {
        payload: merged,
        statusRank: Math.max(existing.statusRank, incomingRank),
        terminal,
        signature,
      });
      this.emitUpdate({
        sessionUpdate: "tool_call_update",
        ...merged,
        toolCallId: merged.toolCallId,
      });
    }
  }

  private answerQuestions(snapshot: SessionSnapshot): void {
    for (const question of snapshot.pendingQuestions ?? []) {
      void this.handleQuestion(question);
    }
  }

  private abortQuestionRequests(): void {
    for (const controller of this.questionControllers.values()) {
      controller.abort();
    }
  }

  /** A Ling `ask_user` call: show the client's form, or cancel so the run never blocks. */
  private async handleQuestion(question: QuestionRequest): Promise<void> {
    const callId = question.callId;
    if (!callId || this.answeredQuestions.has(callId)) {
      return;
    }
    this.answeredQuestions.add(callId);
    try {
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
      const controller = new AbortController();
      this.questionControllers.set(callId, controller);
      try {
        const built = buildElicitationForm(
          this.deps.sessionId,
          callId,
          question.questions,
          this.deps.surface,
        );
        const response = await this.deps.requestElicitation(
          built.request,
          controller.signal,
        );
        if (controller.signal.aborted) {
          return;
        }
        if (!response || response.action !== "accept") {
          this.cancelQuestion(callId, null);
          return;
        }
        const answers = answersFromElicitation(
          built.fields,
          (response.content as Record<string, unknown> | undefined) ?? {},
        );
        await client.call(
          "question.answer",
          { callId, answers },
          20_000,
        );
      } catch (cause) {
        if (!controller.signal.aborted) {
          this.deps.log(
            `question failed: ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
          );
          this.cancelQuestion(callId, null);
        }
      } finally {
        if (this.questionControllers.get(callId) === controller) {
          this.questionControllers.delete(callId);
        }
      }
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
    const toolCall = permissionToolCallFromApproval(
      approval,
      this.deps.surface,
    );
    const controller = new AbortController();
    this.approvalControllers.set(approval.id, controller);
    try {
      const outcome = await this.deps.requestPermission(
        this.deps.sessionId,
        toolCall,
        freshPermissionOptions(approval),
        controller.signal,
      );
      if (controller.signal.aborted) {
        return;
      }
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
      if (this.approvalControllers.get(approval.id) === controller) {
        this.approvalControllers.delete(approval.id);
      }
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

function taskNotificationTasks(entry: TimelineEntry): unknown[] {
  return Array.isArray(entry.tasks) ? entry.tasks : [];
}

function taskNotificationEntryKey(
  entry: TimelineEntry,
  index: number,
): string {
  const id = nonEmptyString(entry.id);
  if (id) {
    return id;
  }
  const taskIds = taskNotificationTasks(entry)
    .map((task) => parseBackgroundTask(task)?.id)
    .filter((id): id is string => typeof id === "string");
  if (taskIds.length > 0) {
    return `tasks:${taskIds.join(",")}`;
  }
  return `entry:${nonEmptyString(entry.runId) ?? ""}:${index}`;
}

function isApprovalMode(value: string): value is ApprovalMode {
  return (
    value === "manual" ||
    value === "accept-write" ||
    value === "auto"
  );
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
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
