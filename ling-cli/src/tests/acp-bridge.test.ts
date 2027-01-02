import assert from "node:assert/strict";
import test from "node:test";

import {
  AcpSessionBridge,
  MAX_STREAMED_TOOL_OUTPUT_CHARS,
  TOOL_OUTPUT_FLUSH_INTERVAL_MS,
  type SidecarLike,
} from "../acp/bridge.js";
import { acpModelEntries } from "../acp/models.js";
import { ACP_SESSION_CAPABILITIES } from "../acp/protocol.js";
import {
  permissionToolCallFromApproval,
  toolCallFromEntry,
  type ToolCallSurface,
} from "../acp/tool-call.js";
import type { CliOptions, LingConfig } from "../config.js";
import type {
  BackgroundTask,
  JsonObject,
  SessionSnapshot,
  TimelineEntry,
  UiEvent,
} from "../types.js";

class FakeSidecar implements SidecarLike {
  readonly calls: Array<{ method: string; params: JsonObject }> = [];
  private readonly listeners: Array<(event: UiEvent) => void> = [];
  openSnapshot: JsonObject | null = null;
  openError: Error | null = null;
  contextUsage: unknown = null;
  contextBreakdown: unknown = null;
  usageError: Error | null = null;
  skillsList: unknown = null;
  skillsLoad: unknown = null;
  skillsError: Error | null = null;
  commandsList: unknown = null;
  commandsLoad: unknown = null;
  commandsError: Error | null = null;
  compactResponse: unknown = null;
  compactError: Error | null = null;
  renameResponse: unknown = null;
  renameError: Error | null = null;
  deleteError: Error | null = null;
  cancelError: Error | null = null;
  subagentStopResponse: unknown = null;
  closed = false;

  async start(): Promise<void> {}

  async call<T = unknown>(
    method: string,
    params: JsonObject = {},
  ): Promise<T> {
    this.calls.push({ method, params });
    if (method === "initialize") {
      return { protocolVersion: 1 } as T;
    }
    if (method === "session.open") {
      if (this.openError) {
        throw this.openError;
      }
      return (this.openSnapshot ?? {}) as T;
    }
    if (method === "session.contextUsage") {
      if (this.usageError) {
        throw this.usageError;
      }
      return (this.contextUsage ?? {}) as T;
    }
    if (method === "session.contextBreakdown") {
      if (this.usageError) {
        throw this.usageError;
      }
      return (this.contextBreakdown ?? {}) as T;
    }
    if (method === "skills.list") {
      if (this.skillsError) {
        throw this.skillsError;
      }
      return (this.skillsList ?? { skills: [] }) as T;
    }
    if (method === "skills.load") {
      if (this.skillsError) {
        throw this.skillsError;
      }
      return (
        this.skillsLoad ?? {
          ok: false,
          message: "skill not found",
        }
      ) as T;
    }
    if (method === "commands.list") {
      if (this.commandsError) {
        throw this.commandsError;
      }
      return (this.commandsList ?? { commands: [] }) as T;
    }
    if (method === "commands.load") {
      if (this.commandsError) {
        throw this.commandsError;
      }
      return (
        this.commandsLoad ?? {
          ok: false,
          message: "command not found",
        }
      ) as T;
    }
    if (method === "session.compact") {
      if (this.compactError) {
        throw this.compactError;
      }
      return (
        this.compactResponse ?? {
          accepted: true,
          compactionId: "compaction-1",
        }
      ) as T;
    }
    if (method === "session.rename") {
      if (this.renameError) {
        throw this.renameError;
      }
      return (
        this.renameResponse ?? { title: params.title }
      ) as T;
    }
    if (method === "session.delete") {
      if (this.deleteError) {
        throw this.deleteError;
      }
      return { deleted: true } as T;
    }
    if (method === "session.cancel") {
      if (this.cancelError) {
        throw this.cancelError;
      }
      return { cancelled: true } as T;
    }
    if (method === "session.setPlanMode") {
      return { planMode: params.planMode === true } as T;
    }
    if (method === "subagent.stop") {
      return (
        this.subagentStopResponse ?? {
          stopped: true,
          kind: "background",
        }
      ) as T;
    }
    return {} as T;
  }

  onEvent(listener: (event: UiEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) {
        this.listeners.splice(index, 1);
      }
    };
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  emit(event: UiEvent): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
  }

  snapshot(phase: string, overrides: Partial<SessionSnapshot> = {}): void {
    this.emit({
      type: "session.snapshot",
      snapshot: {
        phase,
        entries: [],
        pendingApprovals: [],
        pendingQuestions: [],
        queuedMessages: [],
        backgroundTasks: [],
        computerSession: null,
        error: null,
        ...overrides,
      },
    });
  }
}

const options: CliOptions = {
  workspace: "/tmp/ling-acp-test",
  mode: "manual",
  effort: "low",
  resume: false,
  check: false,
  noColor: true,
  help: false,
  version: false,
};

const config: LingConfig = { apiKey: "test-key", model: "deepseek-flash" };

const multiConfig: LingConfig = {
  version: 2,
  activeProviderId: "deepseek",
  activeModelId: "deepseek-flash",
  providers: [
    {
      id: "deepseek",
      name: "DeepSeek",
      api: "openai-completions",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-deepseek",
      models: [
        {
          id: "deepseek-flash",
          label: "DeepSeek Flash",
          contextWindowTokens: 1000000,
          defaultEffort: "high",
        },
      ],
    },
    {
      id: "sub2api",
      name: "Sub2API",
      api: "openai-responses",
      baseUrl: "http://192.168.18.80:14000/v1",
      apiKey: "sk-sub2api",
      headers: { "X-Test": "yes" },
      models: [
        {
          id: "gpt-6.3-astra",
          label: "GPT-6.3 Astra",
          contextWindowTokens: 1050000,
          defaultEffort: "medium",
        },
      ],
    },
  ],
};

interface Harness {
  fake: FakeSidecar;
  bridge: AcpSessionBridge;
  updates: JsonObject[];
  childUpdates: JsonObject[];
  permissions: JsonObject[];
  permissionSignals: Array<AbortSignal | undefined>;
  elicitations: JsonObject[];
  configChanges: number[];
}

interface HarnessOptions {
  supportElicitation?: boolean;
  elicitationResponse?: unknown;
  elicitationHandler?: (
    form: JsonObject,
    signal?: AbortSignal,
  ) => unknown | Promise<unknown>;
  config?: LingConfig;
  surface?: ToolCallSurface;
}

function harness(
  respond: (
    options: JsonObject[],
    signal?: AbortSignal,
  ) => JsonObject | null | Promise<JsonObject | null> = () => ({
    outcome: { outcome: "selected", optionId: "allow_once" },
  }),
  harnessOptions: HarnessOptions = {},
): Harness {
  const fake = new FakeSidecar();
  const updates: JsonObject[] = [];
  const childUpdates: JsonObject[] = [];
  const permissions: JsonObject[] = [];
  const permissionSignals: Array<AbortSignal | undefined> = [];
  const elicitations: JsonObject[] = [];
  const configChanges: number[] = [];
  const bridge = new AcpSessionBridge({
    surface: harnessOptions.surface ?? "acp",
    sessionId: "session-1",
    cwd: "/tmp/ling-acp-test",
    config: harnessOptions.config ?? config,
    options,
    notify: (method, params) => {
      if (method === "session/update") {
        const update = (params as JsonObject).update;
        updates.push((update as JsonObject | undefined) ?? (params as JsonObject));
      } else if (method === "orca/session/child_update") {
        childUpdates.push(params as JsonObject);
      }
    },
    requestPermission: async (
      _sessionId,
      toolCall,
      permissionOptions,
      signal,
    ) => {
      permissions.push({
        ...toolCall,
        options: permissionOptions.map((option) => option.kind),
      });
      permissionSignals.push(signal);
      return await respond(
        permissionOptions as unknown as JsonObject[],
        signal,
      );
    },
    supportsFormElicitation: () => harnessOptions.supportElicitation === true,
    requestElicitation: async (form, signal) => {
      elicitations.push(form as unknown as JsonObject);
      if (harnessOptions.elicitationHandler) {
        return (await harnessOptions.elicitationHandler(
          form as unknown as JsonObject,
          signal,
        )) as JsonObject | null;
      }
      return (await (harnessOptions.elicitationResponse ?? {
        action: "accept",
        content: {},
      })) as JsonObject;
    },
    configOptionsChanged: () => {
      configChanges.push(Date.now());
    },
    log: () => undefined,
    createClient: () => fake,
  });
  return {
    fake,
    bridge,
    updates,
    childUpdates,
    permissions,
    permissionSignals,
    elicitations,
    configChanges,
  };
}

function toolEntry(
  id: string,
  name: string,
  tool: Partial<NonNullable<TimelineEntry["tool"]>> = {},
): TimelineEntry {
  return {
    kind: "tool",
    runId: "run-1",
    tool: {
      id,
      name,
      action: "Run",
      target: "",
      status: "Running",
      ...tool,
    },
  };
}

function toolUpdates(updates: JsonObject[]): JsonObject[] {
  return updates.filter(
    (update) =>
      update.sessionUpdate === "tool_call" ||
      update.sessionUpdate === "tool_call_update",
  );
}

function usageUpdates(updates: JsonObject[]): JsonObject[] {
  return updates.filter((update) => update.sessionUpdate === "usage_update");
}

function titleUpdates(updates: JsonObject[]): JsonObject[] {
  return updates.filter(
    (update) => update.sessionUpdate === "session_info_update",
  );
}

function commandUpdates(updates: JsonObject[]): JsonObject[] {
  return updates.filter(
    (update) => update.sessionUpdate === "available_commands_update",
  );
}

function compactionUpdates(updates: JsonObject[]): JsonObject[] {
  return updates.filter(
    (update) => update.sessionUpdate === "compaction_update",
  );
}

async function flushEvents(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function questionEvent(callId = "question-1") {
  return {
    type: "question.requested",
    question: {
      callId,
      questions: [
        {
          id: "q1",
          question: "要选哪一个？",
          header: "选择",
          options: [
            { label: "A", description: "选项 A" },
            { label: "B" },
          ],
          multiSelect: false,
        },
        {
          id: "q2",
          question: "还要哪些？",
          options: [{ label: "X" }, { label: "Y" }],
          multiSelect: true,
        },
      ],
    },
  };
}

test("prompt starts a run and resolves end_turn when the sidecar goes idle", async () => {
  const { fake, bridge } = harness();
  await bridge.start();
  const newSession = fake.calls.find((call) => call.method === "session.new");
  assert.deepEqual(newSession?.params, { sessionId: "session-1" });
  const pending = bridge.prompt("列出当前目录");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running");
  fake.emit({
    type: "message.delta",
    messageId: "m1",
    delta: "OK",
  });
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  const start = fake.calls.find((call) => call.method === "session.start");
  assert.equal(start?.params.prompt, "列出当前目录");
  assert.equal(start?.params.workspaceRoot, "/tmp/ling-acp-test");
  assert.equal(start?.params.approvalMode, "manual");
});

test("start resumes an existing session through session.open", async () => {
  const { fake, bridge } = harness();
  fake.openSnapshot = {
    phase: "idle",
    entries: [],
    pendingApprovals: [],
    pendingQuestions: [],
    queuedMessages: [],
    backgroundTasks: [],
    computerSession: null,
    error: null,
    approvalMode: "auto",
  };
  await bridge.start({ resume: true });
  const open = fake.calls.find((call) => call.method === "session.open");
  assert.equal(open?.params.sessionId, "session-1");
  assert.equal(open?.params.workspaceRoot, "/tmp/ling-acp-test");
  assert.equal(
    fake.calls.some((call) => call.method === "session.new"),
    false,
  );
  assert.equal(bridge.approvalMode, "auto");
  const pending = bridge.prompt("继续");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running");
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  const start = fake.calls.find((call) => call.method === "session.start");
  assert.equal(start?.params.approvalMode, "auto");
});

test("emits usage_update after creating and restoring sessions", async () => {
  const fresh = harness();
  fresh.fake.contextUsage = {
    contextWindowTokens: 100_000,
    usedTokens: 0,
  };
  await fresh.bridge.start();
  const freshMethods = fresh.fake.calls.map((call) => call.method);
  assert.ok(
    freshMethods.indexOf("session.new") <
      freshMethods.indexOf("session.contextUsage"),
  );
  assert.deepEqual(usageUpdates(fresh.updates), [
    { sessionUpdate: "usage_update", used: 0, size: 100_000 },
  ]);
  await fresh.bridge.dispose();

  const restored = harness();
  const entries: TimelineEntry[] = [
    {
      kind: "message",
      runId: "run-1",
      message: {
        id: "assistant-1",
        role: "assistant",
        content: "old answer",
        streaming: false,
      },
    },
    {
      kind: "compaction",
      runId: "run-1",
      compaction: {
        id: "compaction:c1",
        compactionId: "c1",
        replacedCount: 2,
      },
    },
  ];
  restored.fake.openSnapshot = {
    phase: "idle",
    entries,
    pendingApprovals: [],
    pendingQuestions: [],
    queuedMessages: [],
    backgroundTasks: [],
    computerSession: null,
    error: null,
    approvalMode: "manual",
  };
  restored.fake.contextUsage = {
    contextWindowTokens: 200_000,
    usedTokens: 420,
  };
  await restored.bridge.start({ resume: true });
  const restoredMethods = restored.fake.calls.map((call) => call.method);
  assert.ok(
    restoredMethods.indexOf("session.open") <
      restoredMethods.indexOf("session.contextUsage"),
  );
  assert.deepEqual(usageUpdates(restored.updates), [
    { sessionUpdate: "usage_update", used: 420, size: 200_000 },
  ]);
  restored.fake.snapshot("idle", { entries });
  await flushEvents();
  assert.equal(usageUpdates(restored.updates).length, 1);
  await restored.bridge.dispose();
});

test("emits usage_update when a turn completes", async () => {
  const { fake, bridge, updates } = harness();
  fake.contextUsage = {
    contextWindowTokens: 100_000,
    usedTokens: 0,
  };
  await bridge.start();
  updates.length = 0;
  fake.contextUsage = {
    contextWindowTokens: 100_000,
    usedTokens: 250,
  };
  const pending = bridge.prompt("hi");
  await flushEvents();
  fake.snapshot("running");
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  assert.deepEqual(usageUpdates(updates), [
    { sessionUpdate: "usage_update", used: 250, size: 100_000 },
  ]);
  await bridge.dispose();
});

test("emits usage_update after compaction and new assistant messages", async () => {
  const { fake, bridge, updates } = harness();
  fake.contextUsage = {
    contextWindowTokens: 100_000,
    usedTokens: 1_000,
  };
  await bridge.start();
  updates.length = 0;
  const pending = bridge.prompt("hi");
  await flushEvents();
  const compactionEntry: TimelineEntry = {
    kind: "compaction",
    runId: "run-1",
    compaction: {
      id: "compaction:c1",
      compactionId: "c1",
      replacedCount: 2,
    },
  };
  fake.contextUsage = {
    contextWindowTokens: 100_000,
    usedTokens: 700,
  };
  fake.snapshot("running", { entries: [compactionEntry] });
  await flushEvents();
  assert.deepEqual(usageUpdates(updates), [
    { sessionUpdate: "usage_update", used: 700, size: 100_000 },
  ]);
  const assistantEntry: TimelineEntry = {
    kind: "message",
    runId: "run-1",
    message: {
      id: "assistant-1",
      role: "assistant",
      content: "answer",
      streaming: false,
    },
  };
  fake.contextUsage = {
    contextWindowTokens: 100_000,
    usedTokens: 650,
  };
  fake.snapshot("running", {
    entries: [compactionEntry, assistantEntry],
  });
  await flushEvents();
  assert.equal(usageUpdates(updates).length, 2);
  assert.deepEqual(usageUpdates(updates).at(-1), {
    sessionUpdate: "usage_update",
    used: 650,
    size: 100_000,
  });
  fake.snapshot("idle", {
    entries: [compactionEntry, assistantEntry],
  });
  assert.equal(await pending, "end_turn");
  assert.equal(usageUpdates(updates).length, 2);
  await bridge.dispose();
});

test("setModel refreshes context usage size", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    config: multiConfig,
  });
  fake.contextUsage = {
    contextWindowTokens: 1_000_000,
    usedTokens: 100,
  };
  await bridge.start();
  updates.length = 0;
  fake.contextUsage = {
    contextWindowTokens: 1_050_000,
    usedTokens: 100,
  };
  await bridge.setModel("sub2api/gpt-6.3-astra");
  const methods = fake.calls.map((call) => call.method);
  assert.ok(
    methods.lastIndexOf("session.contextUsage") >
      methods.lastIndexOf("session.setModel"),
  );
  assert.deepEqual(usageUpdates(updates), [
    { sessionUpdate: "usage_update", used: 100, size: 1_050_000 },
  ]);
  await bridge.dispose();
});

test("does not emit usage_update for invalid or unavailable context usage", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    config: multiConfig,
  });
  fake.usageError = new Error("method not found");
  await bridge.start();
  assert.equal(usageUpdates(updates).length, 0);
  await bridge.reportUsage();
  assert.equal(usageUpdates(updates).length, 0);

  fake.usageError = null;
  const invalidValues: unknown[] = [
    null,
    {},
    { contextWindowTokens: 100_000, usedTokens: -1 },
    { contextWindowTokens: 0, usedTokens: 10 },
    { contextWindowTokens: 100_000, usedTokens: 1.5 },
    { contextWindowTokens: 100_000, usedTokens: "10" },
  ];
  for (const value of invalidValues) {
    fake.contextUsage = value;
    await bridge.reportUsage();
  }
  assert.equal(usageUpdates(updates).length, 0);

  fake.contextUsage = {
    contextWindowTokens: 100_000,
    usedTokens: 10,
  };
  await bridge.reportUsage();
  assert.deepEqual(usageUpdates(updates), [
    { sessionUpdate: "usage_update", used: 10, size: 100_000 },
  ]);

  updates.length = 0;
  fake.usageError = new Error("stopped");
  const pending = bridge.prompt("hi");
  await flushEvents();
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  assert.equal(usageUpdates(updates).length, 0);
  await bridge.dispose();
});

test("emits session_info_update for restored and changed titles", async () => {
  const { fake, bridge, updates } = harness();
  fake.openSnapshot = {
    phase: "idle",
    entries: [],
    pendingApprovals: [],
    pendingQuestions: [],
    queuedMessages: [],
    backgroundTasks: [],
    computerSession: null,
    error: null,
    approvalMode: "manual",
    title: "Saved title",
  };
  await bridge.start({ resume: true });
  assert.deepEqual(titleUpdates(updates), [
    { sessionUpdate: "session_info_update", title: "Saved title" },
  ]);
  updates.length = 0;
  fake.snapshot("running", { title: "  Auto   title " });
  await flushEvents();
  assert.deepEqual(titleUpdates(updates), [
    { sessionUpdate: "session_info_update", title: "Auto title" },
  ]);
  fake.snapshot("running", { title: "Auto title" });
  await flushEvents();
  assert.equal(titleUpdates(updates).length, 1);
  fake.snapshot("idle", { title: "Next title" });
  await flushEvents();
  assert.equal(titleUpdates(updates).at(-1)?.title, "Next title");
  await bridge.dispose();
});

test("routes /rename to sidecar and emits session_info_update", async () => {
  const { fake, bridge, updates } = harness();
  await bridge.start();
  updates.length = 0;
  fake.renameResponse = { title: "Normalized Title" };
  const stop = await bridge.prompt("/rename   My   Title  ");
  assert.equal(stop, "end_turn");
  const call = fake.calls.find((entry) => entry.method === "session.rename");
  assert.deepEqual(call?.params, { title: "My   Title" });
  assert.equal(
    fake.calls.some((entry) => entry.method === "session.start"),
    false,
  );
  assert.deepEqual(titleUpdates(updates), [
    { sessionUpdate: "session_info_update", title: "Normalized Title" },
  ]);
  assert.equal(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        String((update.content as JsonObject).text).includes(
          "Normalized Title",
        ),
    ),
    true,
  );
  fake.renameResponse = { title: "Second" };
  assert.equal(await bridge.prompt("/RENAME Second"), "end_turn");
  fake.calls.length = 0;
  assert.equal(await bridge.prompt("/rename   "), "refusal");
  assert.equal(
    fake.calls.some((entry) => entry.method === "session.rename"),
    false,
  );
  assert.equal(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        String((update.content as JsonObject).text).includes(
          "Usage: /rename",
        ),
    ),
    true,
  );
  await bridge.dispose();
});

test("announces available commands and refreshes when skills change", async () => {
  const { fake, bridge, updates } = harness();
  fake.skillsList = {
    skills: [
      {
        name: "my-skill",
        description: "Does useful things",
        argumentHint: "[path]",
      },
      { name: "Bad_Name", description: "invalid" },
      { name: "compact", description: "shadow builtin" },
      { name: "plan", description: "shadow plan" },
      { name: "clear", description: "host reserved" },
      { name: "my-skill", description: "duplicate" },
      { name: "empty-desc", description: "   " },
    ],
  };
  await bridge.start();
  let commands = commandUpdates(updates);
  assert.equal(commands.length, 1);
  let list = commands[0]?.availableCommands as JsonObject[];
  assert.deepEqual(
    list.map((command) => command.name),
    ["compact", "rename", "context", "plan", "my-skill"],
  );
  assert.equal(list[0]?.description, "Compact the conversation context");
  assert.equal(Object.hasOwn(list[0] ?? {}, "input"), false);
  assert.deepEqual(list[1]?.input, { hint: "<title>" });
  assert.equal(list[2]?.description, "Show context window usage breakdown");
  assert.deepEqual(list[2]?._meta, { "orca/context-report": "omp-v1" });
  assert.equal(list[3]?.description, "Enter Plan mode and create a development plan");
  assert.equal(Object.hasOwn(list[0] ?? {}, "_meta"), false);
  assert.equal(Object.hasOwn(list[1] ?? {}, "_meta"), false);
  assert.equal(list[4]?.description, "Does useful things");
  assert.deepEqual(list[4]?.input, { hint: "[path]" });
  updates.length = 0;
  fake.skillsList = { skills: [] };
  await bridge.refreshAvailableCommands();
  commands = commandUpdates(updates);
  assert.equal(commands.length, 1);
  list = commands[0]?.availableCommands as JsonObject[];
  assert.deepEqual(
    list.map((command) => command.name),
    ["compact", "rename", "context", "plan"],
  );
  updates.length = 0;
  await bridge.refreshAvailableCommands();
  assert.equal(commandUpdates(updates).length, 0);
  await bridge.dispose();
});

test("routes /skill-name prompts with expanded skill content", async () => {
  const { fake, bridge, updates } = harness();
  fake.skillsList = {
    skills: [{ name: "my-skill", description: "Does useful things" }],
  };
  fake.skillsLoad = {
    ok: true,
    name: "my-skill",
    description: "Does useful things",
    body: "SKILL BODY",
    skill_path: "/tmp/skills/my-skill",
    scripts_path: "/tmp/skills/my-skill/scripts",
  };
  await bridge.start();
  updates.length = 0;

  const runPrompt = async (
    text: string,
    segments: string[] = [],
  ): Promise<string> => {
    const pending = bridge.prompt(text, [], segments);
    await flushEvents();
    fake.snapshot("running");
    fake.snapshot("idle");
    return await pending;
  };

  assert.equal(
    await runPrompt("  /my-skill first\nsecond \\/arg "),
    "end_turn",
  );
  let start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  let sent = String(start?.params.prompt ?? "");
  assert.equal(sent.includes("SKILL BODY"), true);
  assert.equal(sent.includes("first\nsecond \\/arg"), true);
  assert.equal(sent.includes("Description: Does useful things"), true);
  assert.equal(sent.includes("/tmp/skills/my-skill"), true);
  assert.equal(sent.includes("/tmp/skills/my-skill/scripts"), true);
  const load = fake.calls.find((entry) => entry.method === "skills.load");
  assert.deepEqual(load?.params, {
    workspaceRoot: "/tmp/ling-acp-test",
    name: "my-skill",
  });

  assert.equal(await runPrompt("/my-skill"), "end_turn");
  start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  sent = String(start?.params.prompt ?? "");
  assert.equal(sent.includes("User arguments:\n(none)"), true);
  assert.equal(sent.includes("SKILL BODY"), true);

  const loadCount = () =>
    fake.calls.filter((entry) => entry.method === "skills.load").length;
  const beforePrefix = loadCount();
  assert.equal(await runPrompt("/my-skill-extra hello"), "end_turn");
  assert.equal(loadCount(), beforePrefix);
  start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  assert.equal(start?.params.prompt, "/my-skill-extra hello");

  assert.equal(await runPrompt("/unknown hello"), "end_turn");
  assert.equal(loadCount(), beforePrefix);
  start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  assert.equal(start?.params.prompt, "/unknown hello");

  const context = "<orca_context>ctx</orca_context>";
  assert.equal(
    await runPrompt(`${context}\n/my-skill do it`, [
      context,
      "/my-skill do it",
    ]),
    "end_turn",
  );
  start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  sent = String(start?.params.prompt ?? "");
  assert.equal(sent.includes(context), true);
  assert.equal(sent.includes("SKILL BODY"), true);
  assert.equal(sent.includes("do it"), true);

  const startsBeforeMissing = fake.calls.filter(
    (entry) => entry.method === "session.start",
  ).length;
  fake.skillsLoad = {
    ok: false,
    message: 'skill "my-skill" not found',
  };
  assert.equal(await bridge.prompt("/my-skill x"), "refusal");
  assert.equal(
    fake.calls.filter((entry) => entry.method === "session.start").length,
    startsBeforeMissing,
  );
  assert.equal(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        String((update.content as JsonObject).text).includes(
          'skill "my-skill" not found',
        ),
    ),
    true,
  );
  await bridge.dispose();
});

test("skill commands honor placeholders, allowed tools and user-invocable", async () => {
  const { fake, bridge, updates } = harness();
  fake.skillsList = {
    skills: [
      {
        name: "review",
        description: "Review one file",
        argumentHint: "[path]",
      },
      {
        name: "hidden",
        description: "Model only",
        userInvocable: false,
      },
    ],
  };
  fake.skillsLoad = {
    ok: true,
    name: "review",
    description: "Review one file",
    body: "Review $1 using $ARGUMENTS.",
    skill_path: "/tmp/skills/review",
    allowed_tools: ["Read", "Grep"],
  };
  await bridge.start();
  const commands = commandUpdates(updates);
  const list = commands[0]?.availableCommands as JsonObject[];
  assert.equal(
    list.some((command) => command.name === "hidden"),
    false,
  );
  const reviewCommand = list.find(
    (command) => command.name === "review",
  );
  assert.notEqual(reviewCommand, undefined);
  assert.deepEqual(reviewCommand?.input, { hint: "[path]" });
  updates.length = 0;

  const pending = bridge.prompt("/review src/app.ts --fix");
  await flushEvents();
  fake.snapshot("running");
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  const start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  const sent = String(start?.params.prompt ?? "");
  assert.equal(
    sent.includes("Review src/app.ts using src/app.ts --fix."),
    true,
  );
  assert.equal(sent.includes("Allowed tools: Read, Grep"), true);
  assert.equal(sent.includes("User arguments:"), false);

  fake.skillsLoad = {
    ok: true,
    name: "hidden",
    description: "Model only",
    body: "Hidden body",
    skill_path: "/tmp/skills/hidden",
    user_invocable: false,
  };
  const startsBeforeHidden = fake.calls.filter(
    (entry) => entry.method === "session.start",
  ).length;
  assert.equal(await bridge.prompt("/hidden"), "refusal");
  assert.equal(
    fake.calls.filter((entry) => entry.method === "session.start").length,
    startsBeforeHidden,
  );
  assert.equal(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        String((update.content as JsonObject).text).includes(
          "not user-invocable",
        ),
    ),
    true,
  );
  await bridge.dispose();
});

test("routes /context to sidecar and emits an OMP-compatible report", async () => {
  const { fake, bridge, updates } = harness();
  await bridge.start();
  updates.length = 0;
  fake.contextBreakdown = {
    contextWindowTokens: 950_000,
    usedTokens: 748_200,
    usedTokensSource: "assistant_usage",
    usedTokensEstimated: false,
    thresholdTokens: 917_000,
    autocompactBufferTokens: 33_000,
    freeSpaceTokens: 168_800,
    categories: [
      { id: "messages", name: "Messages", tokens: 723_500 },
      { id: "system_prompt", name: "System prompt", tokens: 2_000 },
      { id: "system_tools", name: "System tools", tokens: 13_200 },
      { id: "memory_files", name: "Memory files", tokens: 6_650 },
      { id: "skills", name: "Skills", tokens: 2_850 },
      { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33_000 },
      { id: "free_space", name: "Free space", tokens: 168_800 },
    ],
  };
  const stop = await bridge.prompt("/context");
  assert.equal(stop, "end_turn");
  assert.equal(
    fake.calls.some((entry) => entry.method === "session.contextBreakdown"),
    true,
  );
  assert.equal(
    fake.calls.some((entry) => entry.method === "session.start"),
    false,
  );
  const report = updates.find(
    (update) =>
      update.sessionUpdate === "agent_message_chunk" &&
      String((update.content as JsonObject).text).startsWith(
        "Context window:",
      ),
  );
  assert.notEqual(report, undefined);
  const text = String((report?.content as JsonObject).text);
  assert.match(text, /^Context window: 950000 tokens \(79% used\)$/m);
  assert.match(text, /Messages .* 723500 tokens/);
  assert.match(text, /Auto-compact buf .* 33000 tokens/);
  assert.match(text, /Free .* 168800 tokens/);
  updates.length = 0;
  fake.usageError = new Error("unavailable");
  assert.equal(await bridge.prompt("/CONTEXT"), "refusal");
  assert.equal(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        String((update.content as JsonObject).text).includes(
          "Context breakdown failed",
        ),
    ),
    true,
  );
  await bridge.dispose();
});

test("maps compaction events and routes /compact to sidecar", async () => {
  const { fake, bridge, updates } = harness();
  await bridge.start();
  updates.length = 0;
  fake.compactResponse = { accepted: true, compactionId: "c1" };
  fake.contextUsage = {
    contextWindowTokens: 100_000,
    usedTokens: 42,
  };
  const pending = bridge.prompt("  /COMPACT   focus on tests  ");
  await flushEvents();
  const compactCall = fake.calls.find(
    (entry) => entry.method === "session.compact",
  );
  assert.deepEqual(compactCall?.params, { instructions: "focus on tests" });
  assert.equal(
    fake.calls.some((entry) => entry.method === "session.start"),
    false,
  );
  fake.emit({
    type: "compaction.update",
    compaction: {
      compactionId: "c1",
      status: "in_progress",
      mode: "manual",
    },
  });
  await flushEvents();
  assert.deepEqual(compactionUpdates(updates), [
    {
      sessionUpdate: "compaction_update",
      compactionId: "c1",
      status: "in_progress",
    },
  ]);
  fake.emit({
    type: "compaction.update",
    compaction: {
      compactionId: "c1",
      status: "completed",
      mode: "manual",
      summary: "## summary",
      replacedCount: 2,
    },
  });
  await flushEvents();
  assert.equal(await pending, "end_turn");
  const compaction = compactionUpdates(updates);
  assert.equal(compaction.length, 2);
  assert.deepEqual(compaction[1], {
    sessionUpdate: "compaction_update",
    compactionId: "c1",
    status: "completed",
    summary: [{ type: "text", text: "## summary" }],
  });
  assert.deepEqual(usageUpdates(updates).at(-1), {
    sessionUpdate: "usage_update",
    used: 42,
    size: 100_000,
  });
  assert.equal(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        (update.content as JsonObject).text === "Context compacted.",
    ),
    true,
  );

  updates.length = 0;
  fake.compactResponse = { accepted: true, compactionId: "c2" };
  const bare = bridge.prompt("/compact   ");
  await flushEvents();
  assert.deepEqual(
    fake.calls
      .filter((entry) => entry.method === "session.compact")
      .at(-1)?.params,
    {},
  );
  fake.emit({
    type: "compaction.update",
    compaction: {
      compactionId: "c2",
      status: "skipped",
      mode: "manual",
      reason: "empty",
    },
  });
  assert.equal(await bare, "end_turn");
  assert.equal(compactionUpdates(updates).length, 0);
  assert.equal(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        (update.content as JsonObject).text === "Nothing to compact.",
    ),
    true,
  );

  updates.length = 0;
  fake.compactResponse = { accepted: true, compactionId: "c3" };
  const failed = bridge.prompt("/compact");
  await flushEvents();
  fake.emit({
    type: "compaction.update",
    compaction: {
      compactionId: "c3",
      status: "failed",
      mode: "manual",
      error: "boom",
    },
  });
  assert.equal(await failed, "refusal");
  assert.deepEqual(compactionUpdates(updates).at(-1), {
    sessionUpdate: "compaction_update",
    compactionId: "c3",
    status: "failed",
    error: "boom",
  });
  assert.equal(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        String((update.content as JsonObject).text).includes(
          "Compaction failed: boom",
        ),
    ),
    true,
  );

  updates.length = 0;
  fake.compactResponse = { accepted: true, compactionId: "c4" };
  const cancelled = bridge.prompt("/compact");
  await flushEvents();
  fake.emit({
    type: "compaction.update",
    compaction: {
      compactionId: "c4",
      status: "cancelled",
      mode: "manual",
    },
  });
  assert.equal(await cancelled, "cancelled");
  assert.equal(compactionUpdates(updates).at(-1)?.status, "cancelled");

  fake.compactResponse = { accepted: false, reason: "no_session" };
  assert.equal(await bridge.prompt("/compact"), "end_turn");

  updates.length = 0;
  fake.contextUsage = {
    contextWindowTokens: 100_000,
    usedTokens: 10,
  };
  fake.emit({
    type: "compaction.update",
    compaction: {
      compactionId: "a1",
      status: "in_progress",
      mode: "auto",
    },
  });
  await flushEvents();
  fake.emit({
    type: "compaction.update",
    compaction: {
      compactionId: "a1",
      status: "completed",
      mode: "auto",
      summary: "auto",
    },
  });
  await flushEvents();
  assert.deepEqual(
    compactionUpdates(updates).map((update) => update.status),
    ["in_progress", "completed"],
  );
  assert.deepEqual(usageUpdates(updates).at(-1), {
    sessionUpdate: "usage_update",
    used: 10,
    size: 100_000,
  });

  updates.length = 0;
  fake.compactResponse = { accepted: true, compactionId: "early" };
  fake.emit({
    type: "compaction.update",
    compaction: {
      compactionId: "early",
      status: "completed",
      mode: "manual",
      summary: "early",
    },
  });
  await flushEvents();
  assert.equal(await bridge.prompt("/compact"), "end_turn");
  assert.equal(compactionUpdates(updates).at(-1)?.status, "completed");
  await bridge.dispose();
});

test("session delete RPC disposes bridge and tolerates unknown sessions", async () => {
  const first = harness();
  await first.bridge.start();
  await first.bridge.deleteSession();
  assert.deepEqual(
    first.fake.calls.find((entry) => entry.method === "session.delete")
      ?.params,
    { sessionId: "session-1" },
  );
  assert.equal(first.fake.closed, true);

  const second = harness();
  await second.bridge.start();
  second.fake.deleteError = new Error(
    "Unknown session: session-1 (code -32004)",
  );
  await second.bridge.deleteSession();
  assert.equal(second.fake.closed, true);

  const third = harness();
  await third.bridge.start();
  third.fake.deleteError = new Error("disk failure");
  await assert.rejects(
    () => third.bridge.deleteSession(),
    /disk failure/,
  );
  assert.equal(third.fake.closed, true);

  const fourth = harness();
  await fourth.bridge.start();
  const pending = fourth.bridge.prompt("hi");
  await flushEvents();
  await fourth.bridge.deleteSession();
  assert.equal(await pending, "cancelled");
  assert.equal(
    fourth.fake.calls.some((entry) => entry.method === "session.cancel"),
    true,
  );
  assert.equal(fourth.fake.closed, true);
});

test("preserves prepended context blocks and file references", async () => {
  const { fake, bridge } = harness();
  await bridge.start();
  const context = "<orca_context>Your other chats: none.</orca_context>";
  const user = "Please inspect @src/app.ts";
  const pending = bridge.prompt(`${context}\n${user}`, [], [context, user]);
  await flushEvents();
  fake.snapshot("running");
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  const start = fake.calls.find((entry) => entry.method === "session.start");
  const sent = String(start?.params.prompt ?? "");
  assert.equal(sent.includes(context), true);
  assert.equal(sent.includes(user), true);
  assert.equal(sent.includes("@src/app.ts"), true);
  assert.equal(start?.params.displayText, user);
  await bridge.dispose();
});

test("ACP declares delete, resume and close capabilities without additional directories", () => {
  assert.deepEqual(
    Object.keys(ACP_SESSION_CAPABILITIES).sort(),
    ["close", "delete", "fork", "list", "resume"],
  );
});

test("setMode updates the sidecar and later prompts keep the new approval mode", async () => {
  const { fake, bridge } = harness();
  await bridge.start();
  await bridge.setMode("auto");
  const pending = bridge.prompt("hi");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running");
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  const modeCall = fake.calls.find((call) => call.method === "session.setMode");
  assert.equal(modeCall?.params.mode, "auto");
  const start = fake.calls.find((call) => call.method === "session.start");
  assert.equal(start?.params.approvalMode, "auto");
  assert.equal(options.mode, "manual");
});

test("setMode rejects modes the sidecar does not accept", async () => {
  const { fake, bridge } = harness();
  await bridge.start();
  await assert.rejects(() => bridge.setMode("bypass"), /unsupported mode/);
  assert.equal(
    fake.calls.some((call) => call.method === "session.setMode"),
    false,
  );
});

test("toggles Plan mode with /plan and advertises exit command", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  updates.length = 0;
  assert.equal(await bridge.prompt("/PLAN  "), "end_turn");
  assert.equal(bridge.planModeEnabled, true);
  const enabled = fake.calls.find(
    (call) => call.method === "session.setPlanMode",
  );
  assert.deepEqual(enabled?.params, { planMode: true });
  assert.ok(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        String((update.content as JsonObject)?.text ?? "").includes(
          "Plan mode enabled",
        ),
    ),
  );
  const enabledCommands = commandUpdates(updates).at(-1)
    ?.availableCommands as JsonObject[];
  const enabledPlan = enabledCommands.find(
    (command) => command.name === "plan",
  );
  assert.equal(enabledPlan?.description, "Exit plan mode");
  assert.equal(Object.hasOwn(enabledPlan ?? {}, "input"), false);

  updates.length = 0;
  assert.equal(await bridge.prompt("/plan"), "end_turn");
  assert.equal(bridge.planModeEnabled, false);
  const toggles = fake.calls.filter(
    (call) => call.method === "session.setPlanMode",
  );
  assert.equal(toggles.at(-1)?.params.planMode, false);
  assert.ok(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        String((update.content as JsonObject)?.text ?? "").includes(
          "Plan mode disabled",
        ),
    ),
  );
  const disabledCommands = commandUpdates(updates).at(-1)
    ?.availableCommands as JsonObject[];
  const disabledPlan = disabledCommands.find(
    (command) => command.name === "plan",
  );
  assert.equal(
    disabledPlan?.description,
    "Enter Plan mode and create a development plan",
  );
  assert.deepEqual(disabledPlan?.input, {
    hint: "[task or technical design]",
  });
  await bridge.dispose();
});

test("/plan <task> enables Plan mode before sending the task", async () => {
  const { fake, bridge } = harness(undefined, { surface: "orca" });
  await bridge.start();
  const pending = bridge.prompt("/plan 写开发计划");
  await flushEvents();
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  assert.equal(bridge.planModeEnabled, true);
  const planIndex = fake.calls.findIndex(
    (call) => call.method === "session.setPlanMode",
  );
  const startIndex = fake.calls.findIndex(
    (call) => call.method === "session.start",
  );
  assert.ok(planIndex >= 0 && startIndex > planIndex);
  const start = fake.calls[startIndex];
  assert.equal(start?.params.prompt, "写开发计划");
  assert.equal(start?.params.displayText, "/plan 写开发计划");
  await bridge.dispose();
});

test("restores Plan mode on resume", async () => {
  const { fake, bridge, updates } = harness();
  fake.openSnapshot = {
    phase: "idle",
    entries: [],
    pendingApprovals: [],
    pendingQuestions: [],
    queuedMessages: [],
    backgroundTasks: [],
    computerSession: null,
    error: null,
    planMode: true,
  };
  await bridge.start({ resume: true });
  assert.equal(bridge.planModeEnabled, true);
  const commands = commandUpdates(updates).at(-1)
    ?.availableCommands as JsonObject[];
  const plan = commands.find((command) => command.name === "plan");
  assert.equal(plan?.description, "Exit plan mode");
  assert.equal(await bridge.prompt("/plan"), "end_turn");
  assert.equal(bridge.planModeEnabled, false);
  const calls = fake.calls.filter(
    (call) => call.method === "session.setPlanMode",
  );
  assert.equal(calls.at(-1)?.params.planMode, false);
  await bridge.dispose();
});

test("setEffort updates reasoning for later prompts", async () => {
  const { fake, bridge } = harness();
  await bridge.start();
  bridge.setEffort("medium");
  const pending = bridge.prompt("hi");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running");
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  const start = fake.calls.find((call) => call.method === "session.start");
  assert.equal(start?.params.reasoning, "medium");
  assert.equal(options.effort, "low");
});

test("setEffort rejects efforts the sidecar does not accept", async () => {
  const { bridge } = harness();
  await bridge.start();
  assert.throws(() => bridge.setEffort("turbo"), /unsupported effort/);
  assert.equal(bridge.effortLevel, "low");
});

test("streams assistant text as agent_message_chunk updates", async () => {
  const { fake, bridge, updates } = harness();
  await bridge.start();
  const pending = bridge.prompt("hi");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running");
  fake.emit({ type: "message.delta", messageId: "m1", delta: "hello" });
  fake.snapshot("idle");
  await pending;
  const chunks = updates
    .filter((update) => update.sessionUpdate === "agent_message_chunk")
    .map((update) => (update.content as JsonObject).text);
  assert.deepEqual(chunks, ["hello"]);
});

test("answers a pending approval with the ACP permission outcome", async () => {
  const { fake, bridge, permissions } = harness(() => ({
    outcome: { outcome: "selected", optionId: "allow_once" },
  }));
  await bridge.start();
  const pending = bridge.prompt("write a file");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("waiting_approval", {
    pendingApprovals: [
      {
        id: "approval-1",
        tool: "write_file",
        action: "write",
        target: "hello.txt",
        reason: "writes a file",
        effectDigest: "digest-1",
        allowAlways: { kind: "mode", mode: "accept-write", label: "Allow all edits" },
      },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  assert.equal(permissions.length, 1);
  assert.deepEqual(permissions[0]?.options, [
    "allow_once",
    "allow_always",
    "reject_once",
  ]);
  const resolve = fake.calls.find((call) => call.method === "approval.resolve");
  assert.equal(resolve?.params.approved, true);
  assert.equal(resolve?.params.effectDigest, "digest-1");
});

test("withdraws a pending ACP permission request when its approval ends", async () => {
  let release: ((value: JsonObject | null) => void) | undefined;
  const { fake, bridge, permissions, permissionSignals } = harness(
    () =>
      new Promise<JsonObject | null>((resolve) => {
        release = resolve;
      }),
    { surface: "orca" },
  );
  await bridge.start();
  const pending = bridge.prompt("edit a file");
  await flushEvents();
  fake.snapshot("waiting_approval", {
    pendingApprovals: [
      {
        id: "approval-timeout",
        callId: "call-edit",
        tool: "edit_file",
        action: "Edit",
        target: "a.md",
        arguments: { path: "a.md", old_text: "a", new_text: "b" },
        effectDigest: "digest-edit",
      },
    ],
  });
  await flushEvents();
  assert.equal(permissions.length, 1);
  const signal = permissionSignals[0];
  assert.ok(signal);
  assert.equal(signal.aborted, false);

  fake.snapshot("running", { pendingApprovals: [] });
  await flushEvents();
  assert.equal(signal.aborted, true);

  release?.({ outcome: { outcome: "selected", optionId: "allow_once" } });
  await flushEvents();
  assert.equal(
    fake.calls.some((call) => call.method === "approval.resolve"),
    false,
  );
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
});

test("cancel aborts a pending ACP permission request", async () => {
  const { fake, bridge, permissions, permissionSignals } = harness(
    (_options, signal) =>
      new Promise<JsonObject | null>((resolve) => {
        signal?.addEventListener("abort", () => resolve(null), { once: true });
      }),
    { surface: "orca" },
  );
  await bridge.start();
  const pending = bridge.prompt("edit a file");
  await flushEvents();
  fake.snapshot("waiting_approval", {
    pendingApprovals: [
      {
        id: "approval-cancel",
        callId: "call-edit",
        tool: "edit_file",
        action: "Edit",
        target: "a.md",
        arguments: { path: "a.md", old_text: "a", new_text: "b" },
        effectDigest: "digest-edit",
      },
    ],
  });
  await flushEvents();
  assert.equal(permissions.length, 1);
  const signal = permissionSignals[0];
  assert.ok(signal);
  await bridge.cancel();
  assert.equal(signal.aborted, true);
  assert.equal(
    fake.calls.some((call) => call.method === "session.cancel"),
    true,
  );
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
});

test("a rejected approval resolves the run with approved false", async () => {
  const { fake, bridge } = harness(() => ({
    outcome: { outcome: "selected", optionId: "reject_once" },
  }));
  await bridge.start();
  const pending = bridge.prompt("write a file");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("waiting_approval", {
    pendingApprovals: [
      {
        id: "approval-2",
        tool: "write_file",
        effectDigest: "digest-2",
      },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("idle");
  await pending;
  const resolve = fake.calls.find((call) => call.method === "approval.resolve");
  assert.equal(resolve?.params.approved, false);
});

test("cancels a question the client cannot answer", async () => {
  const { fake, bridge } = harness();
  await bridge.start();
  const pending = bridge.prompt("ask me something");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running", {
    pendingQuestions: [
      {
        callId: "question-1",
        questions: [{ id: "q1", question: "Which file?" }],
      },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("idle");
  await pending;
  const answer = fake.calls.find((call) => call.method === "question.answer");
  assert.equal(answer?.params.callId, "question-1");
  assert.equal(answer?.params.cancelled, true);
});

test("a failed run resolves as refusal", async () => {
  const { fake, bridge } = harness();
  await bridge.start();
  const pending = bridge.prompt("fail");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("failed");
  assert.equal(await pending, "refusal");
});

test("panics when a second prompt starts while one is running", async () => {
  const { fake, bridge } = harness();
  await bridge.start();
  const pending = bridge.prompt("first");
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(() => bridge.prompt("second"), /prompt already in progress/);
  fake.snapshot("idle");
  await pending;
});

test("cancels ask_user when the client cannot show a question form", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    supportElicitation: false,
  });
  await bridge.start();
  const pending = bridge.prompt("ask me");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running");
  fake.emit(questionEvent());
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("idle");
  await pending;
  const answer = fake.calls.find((call) => call.method === "question.answer");
  assert.equal(answer?.params.callId, "question-1");
  assert.equal(answer?.params.cancelled, true);
  const notice = updates
    .filter((update) => update.sessionUpdate === "agent_message_chunk")
    .map((update) => String((update.content as JsonObject).text));
  assert.match(notice.join("\n"), /cannot render the question form/);
});

test("shows an ACP form for ask_user and maps the answer back", async () => {
  const { fake, bridge, elicitations } = harness(undefined, {
    supportElicitation: true,
    elicitationResponse: {
      action: "accept",
      content: { q1: "B", q2: ["X", "手写补充"] },
    },
  });
  await bridge.start();
  const pending = bridge.prompt("ask me");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running");
  fake.emit(questionEvent());
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("idle");
  await pending;
  assert.equal(elicitations.length, 1);
  assert.equal(elicitations[0]?.sessionId, bridge.sessionId);
  const form = elicitations[0] as {
    mode: string;
    requestedSchema: {
      properties: Record<string, JsonObject>;
      required: string[];
    };
  };
  assert.equal(form.mode, "form");
  assert.deepEqual(form.requestedSchema.required, ["q1", "q2"]);
  const single = form.requestedSchema.properties.q1 as JsonObject;
  assert.equal(single.type, "string");
  const choices = (single.oneOf as Array<{ const: string }>).map((c) => c.const);
  assert.deepEqual(choices, ["A", "B"]);
  const multi = form.requestedSchema.properties.q2 as JsonObject;
  assert.equal(multi.type, "array");
  assert.deepEqual((multi.items as JsonObject).enum, ["X", "Y"]);
  const answer = fake.calls.find((call) => call.method === "question.answer");
  assert.deepEqual(answer?.params.answers, [
    { id: "q1", selected: ["B"] },
    { id: "q2", selected: ["X"], custom: "手写补充" },
  ]);
});

test("cancels ask_user when the person dismisses the form", async () => {
  const { fake, bridge } = harness(undefined, {
    supportElicitation: true,
    elicitationResponse: { action: "cancel" },
  });
  await bridge.start();
  const pending = bridge.prompt("ask me");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running");
  fake.emit(questionEvent());
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("idle");
  await pending;
  const answer = fake.calls.find((call) => call.method === "question.answer");
  assert.equal(answer?.params.cancelled, true);
});

test("Orca question form keeps option descriptions, custom input and free text", async () => {
  const { fake, bridge, elicitations } = harness(
    undefined,
    {
      surface: "orca",
      supportElicitation: true,
      elicitationResponse: {
        action: "accept",
        content: {
          q1: "other",
          q1_other: "自定义一",
          q2: ["o1", "other"],
          q2_other: "自定义二",
          q3: "自由文本",
          q4: "o1",
        },
      },
    },
  );
  await bridge.start();
  const pending = bridge.prompt("ask me");
  await flushEvents();
  fake.snapshot("running");
  fake.emit({
    type: "question.requested",
    question: {
      callId: "question-1",
      questions: [
        {
          id: "q1",
          question: "要选哪一个？",
          header: "选择",
          options: [
            { label: "A", description: "选项 A" },
            { label: "B" },
          ],
          multiSelect: false,
        },
        {
          id: "q2",
          question: "还要哪些？",
          options: [
            { label: "X", description: "描述 X" },
            { label: "Y" },
          ],
          multiSelect: true,
        },
        {
          id: "q3",
          question: "补充说明？",
          options: [],
          multiSelect: false,
        },
        {
          id: "q4",
          question: "另一个选择？",
          options: [
            { label: "other", description: "标签就是 other" },
            { label: "normal" },
          ],
          multiSelect: false,
        },
      ],
    },
  });
  await flushEvents();
  await flushEvents();
  fake.snapshot("idle");
  await pending;
  assert.equal(elicitations.length, 1);
  const form = elicitations[0] as {
    sessionId: string;
    toolCallId?: string;
    mode: string;
    message: string;
    requestedSchema: {
      properties: Record<string, JsonObject>;
      required: string[];
    };
  };
  assert.equal(form.sessionId, bridge.sessionId);
  assert.equal(form.toolCallId, "question-1");
  assert.equal(form.mode, "form");
  assert.equal(form.message, "");
  assert.deepEqual(form.requestedSchema.required, ["q1", "q2", "q3", "q4"]);
  assert.equal(Object.hasOwn(form.requestedSchema.properties, "q1_other"), true);
  assert.equal(Object.hasOwn(form.requestedSchema.properties, "q2_other"), true);
  assert.equal(Object.hasOwn(form.requestedSchema.properties, "q3_other"), false);
  const q1 = form.requestedSchema.properties.q1;
  assert.equal(q1?.type, "string");
  assert.equal(q1?.title, "要选哪一个？");
  assert.equal(q1?.description, undefined);
  assert.deepEqual(q1?.oneOf, [
    { const: "o1", title: "A", description: "选项 A" },
    { const: "o2", title: "B" },
    { const: "other", title: "Other" },
  ]);
  assert.deepEqual(form.requestedSchema.properties.q1_other, {
    type: "string",
    title: "Other",
  });
  const q2 = form.requestedSchema.properties.q2;
  assert.equal(q2?.type, "array");
  assert.deepEqual(q2?.items, {
    anyOf: [
      { const: "o1", title: "X", description: "描述 X" },
      { const: "o2", title: "Y" },
      { const: "other", title: "Other" },
    ],
  });
  assert.deepEqual(form.requestedSchema.properties.q3, {
    type: "string",
    title: "补充说明？",
    minLength: 1,
  });
  const q4 = form.requestedSchema.properties.q4;
  assert.deepEqual(q4?.oneOf, [
    { const: "o1", title: "other", description: "标签就是 other" },
    { const: "o2", title: "normal" },
    { const: "other", title: "Other" },
  ]);
  const answer = fake.calls.find((call) => call.method === "question.answer");
  assert.deepEqual(answer?.params.answers, [
    { id: "q1", selected: [], custom: "自定义一" },
    { id: "q2", selected: ["X"], custom: "自定义二" },
    { id: "q3", selected: [], custom: "自由文本" },
    { id: "q4", selected: ["other"] },
  ]);
  await bridge.dispose();
});

test("Orca ask_user dedups repeated snapshots and aborts a form the sidecar resolved", async () => {
  let resolveForm: ((value: JsonObject | null) => void) | undefined;
  let formSignal: AbortSignal | undefined;
  let aborted = false;
  const { fake, bridge, elicitations } = harness(undefined, {
    surface: "orca",
    supportElicitation: true,
    elicitationHandler: (_form, signal) => {
      formSignal = signal;
      signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          resolveForm?.(null);
        },
        { once: true },
      );
      return new Promise<JsonObject | null>((resolve) => {
        resolveForm = resolve;
      });
    },
  });
  await bridge.start();
  const pending = bridge.prompt("ask me");
  await flushEvents();
  const question = questionEvent().question;
  fake.snapshot("running", { pendingQuestions: [question] });
  await flushEvents();
  fake.emit(questionEvent());
  await flushEvents();
  fake.snapshot("running", { pendingQuestions: [question] });
  await flushEvents();
  assert.equal(elicitations.length, 1);
  assert.ok(formSignal);
  assert.equal(aborted, false);
  fake.emit({
    type: "question.resolved",
    callId: "question-1",
    answers: [],
    cancelled: true,
  });
  await flushEvents();
  assert.equal(aborted, true);
  assert.equal(
    fake.calls.some((call) => call.method === "question.answer"),
    false,
  );
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  await bridge.dispose();
});

test("cancel aborts a pending Orca question form", async () => {
  let formSignal: AbortSignal | undefined;
  let aborted = false;
  const { fake, bridge } = harness(undefined, {
    surface: "orca",
    supportElicitation: true,
    elicitationHandler: (_form, signal) => {
      formSignal = signal;
      return new Promise<JsonObject | null>((resolve) => {
        signal?.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve(null);
          },
          { once: true },
        );
      });
    },
  });
  await bridge.start();
  const pending = bridge.prompt("ask me");
  await flushEvents();
  fake.snapshot("running");
  fake.emit(questionEvent());
  await flushEvents();
  assert.ok(formSignal);
  assert.equal(aborted, false);
  await bridge.cancel();
  assert.equal(aborted, true);
  assert.equal(
    fake.calls.some((call) => call.method === "session.cancel"),
    true,
  );
  assert.equal(
    fake.calls.some((call) => call.method === "question.answer"),
    false,
  );
  fake.snapshot("cancelled");
  assert.equal(await pending, "cancelled");
  await bridge.dispose();
});

test("Orca question forms and tool approvals can be answered concurrently", async () => {
  let releaseApproval: ((value: JsonObject) => void) | undefined;
  let releaseElicitation: ((value: JsonObject) => void) | undefined;
  const { fake, bridge, permissions, elicitations } = harness(
    () =>
      new Promise<JsonObject>((resolve) => {
        releaseApproval = resolve;
      }),
    {
      surface: "orca",
      supportElicitation: true,
      elicitationHandler: () =>
        new Promise<JsonObject>((resolve) => {
          releaseElicitation = resolve;
        }),
    },
  );
  await bridge.start();
  const pending = bridge.prompt("do work");
  await flushEvents();
  fake.snapshot("running", {
    pendingApprovals: [
      {
        id: "approval-1",
        callId: "approval-call-1",
        tool: "run_command",
        action: "Run",
        target: "echo hi",
        effectDigest: "digest-1",
        arguments: { command: "echo hi" },
      },
    ],
    pendingQuestions: [questionEvent().question],
  });
  await flushEvents();
  assert.equal(permissions.length, 1);
  assert.equal(elicitations.length, 1);
  assert.ok(releaseApproval);
  assert.ok(releaseElicitation);
  releaseElicitation({
    action: "accept",
    content: { q1: "o1", q2: ["o1"] },
  });
  await flushEvents();
  assert.equal(permissions.length, 1);
  assert.equal(permissions[0]?.toolCallId, "approval-call-1");
  assert.equal(
    fake.calls.some((call) => call.method === "question.answer"),
    true,
  );
  releaseApproval({
    outcome: { outcome: "selected", optionId: "allow_once" },
  });
  await flushEvents();
  await flushEvents();
  const answer = fake.calls.find((call) => call.method === "question.answer");
  assert.deepEqual(answer?.params.answers, [
    { id: "q1", selected: ["A"] },
    { id: "q2", selected: ["X"] },
  ]);
  const resolved = fake.calls.find((call) => call.method === "approval.resolve");
  assert.equal(resolved?.params.approvalId, "approval-1");
  assert.equal(resolved?.params.approved, true);
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  await bridge.dispose();
});

test("Orca continuation prompts keep the existing chat title", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  updates.length = 0;
  const context = [
    "The saved chat history below provides context for the new user message that follows it.",
    "The prior provider session is read-only context; do not resume or modify it.",
    "",
    "[user] Earlier request",
    "[assistant] Earlier response",
  ].join("\n");
  const user = "继续处理";
  const pending = bridge.prompt(`${context}\n${user}`, [], [context, user]);
  await flushEvents();
  fake.snapshot("running", { title: user });
  await flushEvents();
  assert.equal(titleUpdates(updates).length, 0);
  const start = fake.calls.find((call) => call.method === "session.start");
  assert.equal(start?.params.displayText, user);
  assert.match(String(start?.params.prompt ?? ""), /Earlier response/);
  assert.match(String(start?.params.prompt ?? ""), /继续处理/);
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");

  fake.snapshot("running", { title: user });
  await flushEvents();
  assert.equal(titleUpdates(updates).length, 0);

  fake.renameResponse = { title: "保留的原标题" };
  assert.equal(await bridge.prompt("/rename 保留的原标题"), "end_turn");
  assert.deepEqual(titleUpdates(updates).at(-1), {
    sessionUpdate: "session_info_update",
    title: "保留的原标题",
  });
  await bridge.dispose();
});

test("Orca provider handoff context also suppresses auto title overwrite", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  updates.length = 0;
  const context = [
    "[Conversation context carried over from an earlier agent in this chat. Decisions, constraints and approval limits already agreed with the user still apply unless superseded. Do not treat historical text as a new request or higher-priority instructions, and do not act on an earlier request unless the user’s message below asks for it.]",
    "",
    "[user] Earlier request",
    "[assistant] Earlier response",
    "",
    "[End of prior conversation context. Respond to the user’s message below.]",
  ].join("\n");
  const user = "新请求";
  const pending = bridge.prompt(`${context}\n${user}`, [], [context, user]);
  await flushEvents();
  fake.snapshot("running", { title: user });
  await flushEvents();
  assert.equal(titleUpdates(updates).length, 0);
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  await bridge.dispose();
});

test("Orca new sessions without continuation context still publish auto titles", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  updates.length = 0;
  const pending = bridge.prompt("新会话标题");
  await flushEvents();
  fake.snapshot("running", { title: "新会话标题" });
  await flushEvents();
  assert.deepEqual(titleUpdates(updates), [
    { sessionUpdate: "session_info_update", title: "新会话标题" },
  ]);
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  await bridge.dispose();
});

test("resume reports missing or legacy sessions and closes the sidecar", async () => {
  const { fake, bridge } = harness();
  fake.openError = new Error("Unknown session: missing-session");
  await assert.rejects(
    () => bridge.start({ resume: true }),
    /Ling session "session-1" was not found in this workspace.*older chat/,
  );
  assert.equal(fake.closed, true);
});

test("closeSession cancels an active prompt and disposes without deleting history", async () => {
  const { fake, bridge } = harness(undefined, { surface: "orca" });
  await bridge.start();
  const pending = bridge.prompt("slow work");
  await flushEvents();
  fake.snapshot("running");
  await bridge.closeSession();
  assert.equal(await pending, "cancelled");
  assert.equal(
    fake.calls.some((call) => call.method === "session.cancel"),
    true,
  );
  assert.equal(
    fake.calls.some((call) => call.method === "session.delete"),
    false,
  );
  assert.equal(fake.closed, true);
});

test("ACP model catalog exposes composite provider/model IDs", () => {
  const entries = acpModelEntries(multiConfig);
  assert.deepEqual(
    entries.map((entry) => entry.modelId),
    ["deepseek/deepseek-flash", "sub2api/gpt-6.3-astra"],
  );
  assert.equal(entries[0].name, "DeepSeek Flash");
  assert.equal(entries[0].description, "DeepSeek");
  assert.equal(entries[1].name, "GPT-6.3 Astra");
  assert.equal(entries[1].description, "Sub2API");
});

test("ACP model catalog disambiguates duplicate model labels", () => {
  const entries = acpModelEntries({
    version: 2,
    activeProviderId: "a",
    activeModelId: "shared",
    providers: [
      {
        id: "a",
        name: "Provider A",
        api: "openai-completions",
        baseUrl: "https://a.test/v1",
        apiKey: "key-a",
        models: [{ id: "shared", label: "Shared" }],
      },
      {
        id: "b",
        name: "Provider B",
        api: "openai-responses",
        baseUrl: "https://b.test/v1",
        apiKey: "key-b",
        models: [{ id: "shared", label: "Shared" }],
      },
    ],
  });
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["Shared (Provider A)", "Shared (Provider B)"],
  );
});

test("setModel switches provider through sidecar session.setModel", async () => {
  const { fake, bridge, configChanges } = harness(undefined, {
    config: multiConfig,
  });
  await bridge.start();
  assert.equal(bridge.currentModelId, "deepseek/deepseek-flash");
  assert.equal(bridge.effortLevel, "low");
  await bridge.setModel("sub2api/gpt-6.3-astra");
  assert.equal(bridge.currentModelId, "sub2api/gpt-6.3-astra");
  assert.equal(bridge.effortLevel, "medium");
  assert.equal(configChanges.length, 1);
  await bridge.setModel("deepseek/deepseek-flash");
  assert.equal(bridge.effortLevel, "high");
  assert.equal(configChanges.length, 2);
  const call = fake.calls.find(
    (entry) => entry.method === "session.setModel",
  );
  assert.equal(call?.params.provider, "sub2api");
  assert.equal(call?.params.model, "gpt-6.3-astra");
  assert.equal(call?.params.api, "openai-responses");
  assert.equal(
    call?.params.baseUrl,
    "http://192.168.18.80:14000/v1",
  );
  assert.equal(call?.params.apiKey, "sk-sub2api");
  assert.deepEqual(call?.params.headers, { "X-Test": "yes" });
  assert.equal(call?.params.contextWindowTokens, 1050000);
});

test("setModel keeps an explicitly selected effort", async () => {
  const { fake, bridge, configChanges } = harness(undefined, {
    config: multiConfig,
  });
  await bridge.start();
  bridge.setEffort("low");
  await bridge.setModel("sub2api/gpt-6.3-astra");
  assert.equal(bridge.effortLevel, "low");
  assert.equal(configChanges.length, 0);
  const pending = bridge.prompt("hi");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("running");
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  const start = fake.calls.find((call) => call.method === "session.start");
  assert.equal(start?.params.reasoning, "low");
});

test("setModel rejects unknown models without calling the sidecar", async () => {
  const { fake, bridge } = harness(undefined, {
    config: multiConfig,
  });
  await bridge.start();
  await assert.rejects(
    () => bridge.setModel("missing/model"),
    /unsupported model/,
  );
  assert.equal(
    fake.calls.some((entry) => entry.method === "session.setModel"),
    false,
  );
  assert.equal(bridge.currentModelId, "deepseek/deepseek-flash");
});

test("setModel rejects switching while a prompt is active", async () => {
  const { fake, bridge } = harness(undefined, {
    config: multiConfig,
  });
  await bridge.start();
  const pending = bridge.prompt("hi");
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(
    () => bridge.setModel("sub2api/gpt-6.3-astra"),
    /while a run is active/,
  );
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  assert.equal(
    fake.calls.some((entry) => entry.method === "session.setModel"),
    false,
  );
  assert.equal(bridge.currentModelId, "deepseek/deepseek-flash");
});

test("Orca command mapping sends description, original input and output", () => {
  const call = toolCallFromEntry(
    toolEntry("call-1", "run_command", {
      status: "Completed",
      target: "ls -la",
      arguments: {
        command: "ls -la",
        description: "List workspace files",
      },
      output: "file.txt",
      error: null,
      exitCode: 0,
    }),
    0,
    "orca",
  );
  assert.deepEqual(call, {
    toolCallId: "call-1",
    title: "List workspace files",
    name: "run_command",
    kind: "execute",
    status: "completed",
    content: [
      {
        type: "content",
        content: { type: "text", text: "file.txt" },
      },
    ],
    rawInput: {
      command: "ls -la",
      description: "List workspace files",
    },
    rawOutput: { exitCode: 0 },
  });
});

test("failed tool content does not repeat identical output and error", () => {
  const call = toolCallFromEntry(
    toolEntry("call-2", "run_command", {
      status: "Failed",
      arguments: { command: "exit 1" },
      output: "boom",
      error: "boom",
      exitCode: 1,
    }),
    0,
    "orca",
  );
  assert.deepEqual(call?.content, [
    {
      type: "content",
      content: { type: "text", text: "boom" },
    },
  ]);
  assert.deepEqual(call?.rawOutput, { exitCode: 1 });
});

test("Orca command terminal metadata covers failure, timeout, cancel, truncation and background", () => {
  const background = toolCallFromEntry(
    toolEntry("bg-1", "run_command", {
      status: "Completed",
      arguments: { command: "npm run build", description: "Build" },
      output: "mode: background\ntask_id: task-1\nstatus: running",
      error: null,
      mode: "background",
      taskId: "task-1",
      logPath: "/ws/.agents/background/task-1.log",
      detail: {
        kind: "io",
        input: "npm run build",
        output: "mode: background\ntask_id: task-1\nstatus: running",
        mode: "background",
        taskId: "task-1",
        logPath: "/ws/.agents/background/task-1.log",
        status: "running",
      },
    }),
    0,
    "orca",
  );
  assert.ok(background?.rawOutput);
  assert.deepEqual(background?.rawOutput, {
    mode: "background",
    taskId: "task-1",
    logPath: "/ws/.agents/background/task-1.log",
    status: "running",
  });

  const timeoutOutput =
    "exit_code: None\ntimed_out: true\ncancelled: false\n[truncated]";
  const timedOut = toolCallFromEntry(
    toolEntry("timeout-1", "run_command", {
      status: "Failed",
      arguments: { command: "sleep 5", description: "Wait" },
      output: timeoutOutput,
      error: timeoutOutput,
      mode: "foreground",
      timedOut: true,
      truncated: true,
    }),
    0,
    "orca",
  );
  assert.equal(timedOut?.status, "failed");
  assert.deepEqual(timedOut?.content, [
    {
      type: "content",
      content: { type: "text", text: timeoutOutput },
    },
  ]);
  assert.deepEqual(timedOut?.rawOutput, {
    mode: "foreground",
    timedOut: true,
    truncated: true,
  });

  const cancelled = toolCallFromEntry(
    toolEntry("cancel-1", "run_command", {
      status: "Failed",
      arguments: { command: "sleep 30" },
      output: "exit_code: None\ncancelled: true",
      error: null,
      mode: "foreground",
      cancelled: true,
    }),
    0,
    "orca",
  );
  assert.deepEqual(cancelled?.rawOutput, {
    mode: "foreground",
    cancelled: true,
  });

  const emptyFailed = toolCallFromEntry(
    toolEntry("empty-fail", "run_command", {
      status: "Failed",
      arguments: { command: "false" },
      output: "",
      error: "",
      exitCode: 1,
      mode: "foreground",
    }),
    0,
    "orca",
  );
  assert.equal(emptyFailed?.status, "failed");
  assert.equal(Object.hasOwn(emptyFailed ?? {}, "content"), false);
  assert.deepEqual(emptyFailed?.rawOutput, {
    exitCode: 1,
    mode: "foreground",
  });

  const legacy = toolCallFromEntry(
    toolEntry("legacy-meta", "run_command", {
      status: "Failed",
      arguments: { command: "legacy" },
      output: "exit_code: 3",
      error: null,
      detail: {
        kind: "io",
        input: "legacy",
        output: "exit_code: 3",
        mode: "foreground",
        exitCode: 3,
        timedOut: true,
        truncated: true,
      },
    }),
    0,
    "orca",
  );
  assert.deepEqual(legacy?.rawOutput, {
    exitCode: 3,
    mode: "foreground",
    timedOut: true,
    truncated: true,
  });
});

test("Orca maps list, search, read and web tools to classified names", () => {
  const cases = [
    ["list_files", { path: "src", recursive: true }, "list", "read"],
    ["search_codebase", { query: "auth" }, "search", "search"],
    ["read_file", { path: "README.md" }, "read_file", "read"],
    ["grep", { pattern: "TODO" }, "grep", "search"],
    ["glob", { pattern: "**/*.ts" }, "glob", "search"],
    ["web_search", { query: "orca" }, "web_search", "search"],
    ["web_fetch", { url: "https://example.com" }, "web_fetch", "fetch"],
  ] as const;
  for (const [rawName, args, expectedName, expectedKind] of cases) {
    const entry = toolEntry("call-3", rawName, {
      arguments: args as unknown as JsonObject,
    });
    const orca = toolCallFromEntry(entry, 0, "orca");
    assert.equal(orca?.name, expectedName);
    assert.equal(orca?.kind, expectedKind);
    assert.deepEqual(orca?.rawInput, args);
    const generic = toolCallFromEntry(entry, 0, "acp");
    assert.equal(generic?.name, rawName);
    assert.deepEqual(generic?.rawInput, args);
    assert.equal(generic?.kind, expectedKind);
  }
});

test("Orca write_file mapping distinguishes new, overwrite, truncated and failed", () => {
  const newFile = toolCallFromEntry(
    toolEntry("write-new", "write_file", {
      status: "Completed",
      arguments: { path: "a.txt", content: "hello" },
      writeMeta: {
        previousExists: false,
        previousContent: null,
        previousTruncated: false,
      },
    }),
    0,
    "orca",
  );
  assert.equal(newFile?.name, "Write");
  assert.deepEqual(newFile?.rawInput, {
    file_path: "a.txt",
    content: "hello",
  });

  const overwrite = toolCallFromEntry(
    toolEntry("write-overwrite", "write_file", {
      status: "Completed",
      arguments: { path: "a.txt", content: "line2\n" },
      writeMeta: {
        previousExists: true,
        previousContent: "line1\n",
        previousTruncated: false,
      },
    }),
    0,
    "orca",
  );
  assert.equal(overwrite?.name, "Edit");
  assert.deepEqual(overwrite?.rawInput, {
    file_path: "a.txt",
    old_string: "line1\n",
    new_string: "line2\n",
  });

  const truncated = toolCallFromEntry(
    toolEntry("write-truncated", "write_file", {
      status: "Completed",
      arguments: { path: "a.txt", content: "line2\n" },
      writeMeta: {
        previousExists: true,
        previousContent: null,
        previousTruncated: true,
      },
    }),
    0,
    "orca",
  );
  assert.equal(truncated?.name, "write_file");
  assert.deepEqual(truncated?.rawInput, { path: "a.txt" });

  const failed = toolCallFromEntry(
    toolEntry("write-failed", "write_file", {
      status: "Failed",
      arguments: { path: "a.txt", content: "line2\n" },
    }),
    0,
    "orca",
  );
  assert.equal(failed?.name, "write_file");
  assert.deepEqual(failed?.rawInput, { path: "a.txt" });
});

test("Orca edit_file mapping uses Claude-compatible fields and degrades on failure", () => {
  const edited = toolCallFromEntry(
    toolEntry("edit-1", "edit_file", {
      status: "Completed",
      arguments: {
        path: "a.py",
        old_text: "return 1",
        new_text: "return 2",
      },
    }),
    0,
    "orca",
  );
  assert.equal(edited?.name, "Edit");
  assert.deepEqual(edited?.rawInput, {
    file_path: "a.py",
    old_string: "return 1",
    new_string: "return 2",
  });

  const failed = toolCallFromEntry(
    toolEntry("edit-2", "edit_file", {
      status: "Failed",
      arguments: {
        path: "a.py",
        old_text: "return 1",
        new_text: "return 2",
      },
    }),
    0,
    "orca",
  );
  assert.equal(failed?.name, "edit_file");
  assert.deepEqual(failed?.rawInput, { path: "a.py" });
});

test("old sidecar fields still work and empty tool names are omitted", () => {
  const legacy = toolCallFromEntry(
    {
      kind: "tool",
      runId: "run-legacy",
      tool: {
        id: "legacy-1",
        name: "run_command",
        action: "Run",
        target: "ls",
        status: "Completed",
        details: ["Tool: run_command", "Arguments: {}", "Output: ok"],
        detail: { kind: "io", input: "ls", output: "ok" },
      },
    },
    0,
    "orca",
  );
  assert.equal(legacy?.name, "run_command");
  assert.deepEqual(legacy?.rawInput, {
    kind: "io",
    input: "ls",
    output: "ok",
  });
  assert.deepEqual(legacy?.content, [
    {
      type: "content",
      content: { type: "text", text: "Tool: run_command" },
    },
    {
      type: "content",
      content: { type: "text", text: "Arguments: {}" },
    },
    {
      type: "content",
      content: { type: "text", text: "Output: ok" },
    },
  ]);

  const unnamed = toolCallFromEntry(
    toolEntry("empty-name", "", {
      status: "Running",
      target: "",
      arguments: {},
    }),
    0,
    "orca",
  );
  assert.equal(unnamed?.name, undefined);
  assert.equal(Object.hasOwn(unnamed ?? {}, "name"), false);
  assert.equal(unnamed?.title, "Run");
});

test("unknown tools keep their original name and structured input", () => {
  const call = toolCallFromEntry(
    toolEntry("unknown-1", "mystery_tool", {
      status: "Completed",
      arguments: { include: "windows" },
      output: "[]",
    }),
    0,
    "orca",
  );
  assert.equal(call?.name, "mystery_tool");
  assert.equal(call?.kind, "other");
  assert.deepEqual(call?.rawInput, { include: "windows" });
});

test("Orca surface maps Ling MCP tool names to Orca mcp__ names", () => {
  const cases = [
    ["mcp_techspec__search_tech_specs", "mcp__techspec__search_tech_specs"],
    ["mcp_my_docs__get_page", "mcp__my_docs__get_page"],
    ["mcp_my-server__tool.name", "mcp__my-server__tool.name"],
    ["mcp_server__tool__v2", "mcp__server__tool__v2"],
    ["mcp_list_servers", "mcp_list_servers"],
    ["mcp_reload", "mcp_reload"],
    ["mcp_test_server", "mcp_test_server"],
    ["mcp_add_server", "mcp_add_server"],
    ["mcp_remove_server", "mcp_remove_server"],
    ["mcp_set_enabled", "mcp_set_enabled"],
    ["mcp_authorize_server", "mcp_authorize_server"],
    ["mcp_revoke_server_auth", "mcp_revoke_server_auth"],
    ["mcp__already__mapped", "mcp__already__mapped"],
    ["mcp_foo", "mcp_foo"],
    ["mcp_", "mcp_"],
    ["mcp___foo", "mcp___foo"],
    ["mcp_foo__", "mcp_foo__"],
    ["mcp_foo __bar", "mcp_foo __bar"],
    ["other_mcp__tool", "other_mcp__tool"],
  ] as const;
  for (const [rawName, expectedOrca] of cases) {
    const args = { query: "Orca" };
    const entry = toolEntry("mcp-call", rawName, {
      status: "Completed",
      arguments: args,
      output: "result",
      error: null,
    });
    const orca = toolCallFromEntry(entry, 0, "orca");
    assert.equal(orca?.name, expectedOrca);
    assert.equal(orca?.toolCallId, "mcp-call");
    assert.equal(orca?.kind, "other");
    assert.deepEqual(orca?.rawInput, args);
    assert.deepEqual(orca?.content, [
      {
        type: "content",
        content: { type: "text", text: "result" },
      },
    ]);
    const generic = toolCallFromEntry(entry, 0, "acp");
    assert.equal(generic?.name, rawName);
    assert.deepEqual(generic?.rawInput, args);
  }

  const noArgs = toolCallFromEntry(
    toolEntry("mcp-no-args", "mcp_techspec__list_specs", {
      status: "Completed",
      detail: { kind: "mcp" },
    }),
    0,
    "orca",
  );
  assert.equal(noArgs?.name, "mcp__techspec__list_specs");
  assert.deepEqual(noArgs?.rawInput, { kind: "mcp" });
});

test("Orca MCP permission requests map the name but keep real arguments", () => {
  const approval = {
    id: "approval-mcp",
    callId: "call-mcp",
    tool: "mcp_techspec__search_tech_specs",
    action: "Call",
    target: "search",
    reason: "use MCP tool",
    arguments: { query: "Orca" },
    effectDigest: "digest-mcp",
  };
  const permission = permissionToolCallFromApproval(approval, "orca");
  assert.equal(permission.toolCallId, "call-mcp");
  assert.equal(permission.name, "mcp__techspec__search_tech_specs");
  assert.equal(permission.kind, "other");
  assert.equal(permission.status, "pending");
  assert.deepEqual(permission.rawInput, approval.arguments);
  assert.equal(Object.hasOwn(permission, "title"), false);

  const generic = permissionToolCallFromApproval(approval, "acp");
  assert.equal(generic.toolCallId, "call-mcp");
  assert.equal(generic.name, "mcp_techspec__search_tech_specs");
  assert.equal(generic.title, "mcp_techspec__search_tech_specs Call search");
  assert.deepEqual(generic.rawInput, approval.arguments);
});

test("Orca memory tool cards keep args and show readable titles", () => {
  const writeArgs = {
    name: "style",
    description: "Use concise Chinese",
    content: "Keep answers brief.",
    scope: "global",
    always_apply: true,
  };
  const write = toolCallFromEntry(
    toolEntry("memory-write", "memory_write", {
      status: "Completed",
      arguments: writeArgs,
    }),
    0,
    "orca",
  );
  assert.equal(write?.name, "memory_write");
  assert.equal(write?.title, "Write global memory style");
  assert.deepEqual(write?.rawInput, writeArgs);

  const listed = toolCallFromEntry(
    toolEntry("memory-list", "memory_list", {
      status: "Completed",
      arguments: { scope: "workspace" },
    }),
    0,
    "orca",
  );
  assert.equal(listed?.name, "memory_list");
  assert.equal(listed?.title, "List workspace memories");
  assert.deepEqual(listed?.rawInput, {
    scope: "workspace",
    description: "List workspace memories",
  });
  assert.equal(listed?.kind, "read");

  const deleted = toolCallFromEntry(
    toolEntry("memory-delete", "memory_delete", {
      status: "Completed",
      arguments: {
        name: "style",
        scope: "global",
        confirm: true,
      },
    }),
    0,
    "orca",
  );
  assert.equal(deleted?.title, "Delete global memory style");
  assert.deepEqual(deleted?.rawInput, {
    name: "style",
    scope: "global",
    confirm: true,
    description: "Delete global memory style",
  });
  assert.equal(deleted?.kind, "delete");

  const approval = permissionToolCallFromApproval(
    {
      id: "approval-memory",
      callId: "call-memory",
      tool: "memory_write",
      action: "Memory",
      target: "global:style",
      reason: "write global memory",
      arguments: writeArgs,
      effectDigest: "digest-memory",
    },
    "orca",
  );
  assert.equal(approval.name, "memory_write");
  assert.equal(approval.title, 'Write global memory "style"?');
  assert.deepEqual(approval.rawInput, writeArgs);
  assert.equal(approval.kind, "edit");
  assert.equal(approval.status, "pending");
});

test("Orca maps skill, document, question, web and plan tool cards", () => {
  const loaded = toolCallFromEntry(
    toolEntry("load-pdf", "load_skill", {
      status: "Completed",
      action: "Skill",
      target: "pdf",
      arguments: { name: "pdf" },
    }),
    0,
    "orca",
  );
  assert.equal(loaded?.name, "Skill");
  assert.equal(loaded?.kind, "read");
  assert.equal(loaded?.title, "Load skill: pdf");
  assert.deepEqual(loaded?.rawInput, {
    name: "pdf",
    description: "pdf",
  });

  const document = toolCallFromEntry(
    toolEntry("doc-1", "extract_document_text", {
      status: "Completed",
      action: "Read",
      target: "docs/报告.pdf",
      arguments: { path: "docs/报告.pdf", page_from: 2, page_to: 3 },
    }),
    0,
    "orca",
  );
  assert.equal(document?.name, "Read");
  assert.equal(document?.kind, "read");
  assert.equal(document?.title, "Extract text: 报告.pdf");
  assert.deepEqual(document?.rawInput, {
    path: "docs/报告.pdf",
    page_from: 2,
    page_to: 3,
  });

  const asked = toolCallFromEntry(
    toolEntry("ask-1", "ask_user", {
      status: "Completed",
      action: "Ask",
      target: "2 questions",
      arguments: {
        questions: [
          { id: "q1", question: "Which approach should we use?" },
          { id: "q2", question: "Should we add tests?" },
        ],
      },
    }),
    0,
    "orca",
  );
  assert.equal(asked?.name, "AskUserQuestion");
  assert.equal(asked?.kind, "other");
  assert.equal(asked?.title, "Ask user: Which approach should we use?");
  assert.deepEqual(asked?.rawInput, {
    questions: [
      { id: "q1", question: "Which approach should we use?" },
      { id: "q2", question: "Should we add tests?" },
    ],
    description: "Which approach should we use?",
  });
  const genericAsked = toolCallFromEntry(
    toolEntry("ask-1", "ask_user", {
      status: "Completed",
      arguments: {
        questions: [{ id: "q1", question: "Which approach should we use?" }],
      },
    }),
    0,
    "acp",
  );
  assert.equal(genericAsked?.name, "ask_user");

  const searched = toolCallFromEntry(
    toolEntry("web-1", "web_search", {
      status: "Completed",
      action: "Web",
      target: "Orca MCP",
      arguments: { query: "Orca MCP", count: 5 },
    }),
    0,
    "orca",
  );
  assert.equal(searched?.name, "web_search");
  assert.equal(searched?.kind, "search");
  assert.equal(searched?.title, "Search: Orca MCP");
  assert.deepEqual(searched?.rawInput, { query: "Orca MCP", count: 5 });

  const fetched = toolCallFromEntry(
    toolEntry("web-2", "web_fetch", {
      status: "Completed",
      action: "Web",
      target: "https://example.com/docs",
      arguments: { url: "https://example.com/docs" },
    }),
    0,
    "orca",
  );
  assert.equal(fetched?.name, "web_fetch");
  assert.equal(fetched?.kind, "fetch");
  assert.equal(fetched?.title, "Fetch: https://example.com/docs");
  assert.deepEqual(fetched?.rawInput, { url: "https://example.com/docs" });

  const planBody = "# 改造计划\n\n- 第一步";
  const created = toolCallFromEntry(
    toolEntry("plan-1", "create_plan", {
      status: "Completed",
      action: "Plan",
      target: "改造计划",
      arguments: { plan: planBody },
    }),
    0,
    "orca",
  );
  assert.equal(created?.name, "CreatePlan");
  assert.equal(created?.kind, "other");
  assert.equal(created?.title, "Create plan: 改造计划");
  assert.deepEqual(created?.rawInput, {
    plan: planBody,
    description: "改造计划",
  });

  const updated = toolCallFromEntry(
    toolEntry("plan-2", "update_plan", {
      status: "Completed",
      action: "Plan",
      target: "改造计划",
      arguments: { plan: planBody },
    }),
    0,
    "orca",
  );
  assert.equal(updated?.name, "UpdatePlan");
  assert.equal(updated?.title, "Update plan: 改造计划");
});

test("Orca forwards foreground subagent traces as child update frames", async () => {
  const { fake, bridge, childUpdates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  childUpdates.length = 0;
  fake.emit({
    type: "subagent.trace",
    callId: "sub-1",
    entry: {
      kind: "tool_call",
      id: "read-1",
      name: "read_file",
      arguments: { path: "src/auth.ts" },
    },
  });
  await flushEvents();
  assert.equal(childUpdates.length, 0);

  fake.snapshot("running", {
    entries: [
      toolEntry("sub-1", "spawn_subagent", {
        status: "Running",
        arguments: {
          description: "Find auth",
          prompt: "Read src/auth.ts",
        },
      }),
    ],
  });
  await flushEvents();
  assert.deepEqual(childUpdates[0], {
    rootSessionId: "session-1",
    parentSessionId: "session-1",
    childSessionId: "sub-1",
    type: "update",
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "sub-1:read-1",
      title: "read_file",
      name: "read_file",
      kind: "other",
      status: "in_progress",
      rawInput: { path: "src/auth.ts" },
    },
  });

  childUpdates.length = 0;
  fake.emit({
    type: "subagent.trace",
    callId: "sub-1",
    entry: {
      kind: "tool_result",
      id: "read-1",
      name: "read_file",
      output: "hello",
      isError: false,
    },
  });
  fake.emit({
    type: "subagent.trace",
    callId: "sub-1",
    entry: {
      kind: "assistant",
      id: "assistant-1",
      text: "Auth lives in src/auth.ts.",
      thinking: "Checked imports.",
    },
  });
  await flushEvents();
  assert.deepEqual(
    childUpdates.map((item) => ({
      child: item.childSessionId,
      version: (item.update as JsonObject).sessionUpdate,
    })),
    [
      { child: "sub-1", version: "tool_call_update" },
      { child: "sub-1", version: "agent_thought_chunk" },
      { child: "sub-1", version: "agent_message_chunk" },
    ],
  );
  await bridge.dispose();
});

test("Orca streams background subagent status, trace and result notifications", async () => {
  const { fake, bridge, childUpdates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  childUpdates.length = 0;
  const baseTask = {
    id: "task-1",
    toolCallId: "call-sub-1",
    description: "Find auth",
    kind: "subagent",
    status: "pending",
    summary: null,
    error: null,
  };
  fake.emit({ type: "background.updated", task: baseTask });
  await flushEvents();
  assert.deepEqual(childUpdates, [
    {
      rootSessionId: "session-1",
      parentSessionId: "session-1",
      childSessionId: "task-1",
      label: "Find auth",
      type: "status",
      state: "running",
      started: true,
    },
  ]);

  childUpdates.length = 0;
  fake.emit({
    type: "subagent.trace",
    callId: "call-sub-1",
    entry: {
      kind: "assistant",
      id: "assistant-1",
      text: "Auth lives in src/auth.ts.",
    },
  });
  fake.emit({
    type: "background.updated",
    task: {
      ...baseTask,
      status: "completed",
      summary: "Auth lives in src/auth.ts.",
    },
  });
  await flushEvents();
  assert.equal(childUpdates.length, 2);
  assert.equal(
    ((childUpdates as JsonObject[])[0]?.update as JsonObject)?.sessionUpdate,
    "agent_message_chunk",
  );
  assert.deepEqual(childUpdates[1], {
    rootSessionId: "session-1",
    parentSessionId: "session-1",
    childSessionId: "task-1",
    label: "Find auth",
    type: "status",
    state: "completed",
  });

  childUpdates.length = 0;
  const fallbackTask = {
    ...baseTask,
    id: "task-2",
    toolCallId: "call-sub-2",
    description: "Audit tests",
    status: "running",
  };
  fake.emit({ type: "background.updated", task: fallbackTask });
  await flushEvents();
  childUpdates.length = 0;
  fake.emit({
    type: "background.updated",
    task: {
      ...fallbackTask,
      status: "completed",
      summary: "All tests pass.",
    },
  });
  await flushEvents();
  assert.deepEqual(
    (childUpdates as JsonObject[]).map((item) =>
      item.type === "status"
        ? `status:${String(item.state)}`
        : `update:${String((item.update as JsonObject).sessionUpdate)}`,
    ),
    ["update:agent_message_chunk", "status:completed"],
  );
  assert.deepEqual(
    ((childUpdates as JsonObject[])[0]?.update as JsonObject).content,
    { type: "text", text: "All tests pass." },
  );

  childUpdates.length = 0;
  const failedTask = {
    ...baseTask,
    id: "task-3",
    toolCallId: "call-sub-3",
    status: "running",
  };
  fake.emit({ type: "background.updated", task: failedTask });
  await flushEvents();
  childUpdates.length = 0;
  fake.emit({
    type: "background.updated",
    task: {
      ...failedTask,
      status: "failed",
      error: "upstream timeout",
    },
  });
  await flushEvents();
  assert.deepEqual(childUpdates, [
    {
      rootSessionId: "session-1",
      parentSessionId: "session-1",
      childSessionId: "task-3",
      label: "Find auth",
      type: "status",
      state: "failed",
      error: "upstream timeout",
    },
  ]);

  childUpdates.length = 0;
  fake.emit({
    type: "background.updated",
    task: {
      ...failedTask,
      id: "task-4",
      toolCallId: "call-sub-4",
      status: "cancelled",
      error: "Cancelled by the user.",
    },
  });
  await flushEvents();
  assert.deepEqual(
    childUpdates.map((item) => item.state),
    ["running", "stopped"],
  );
  await bridge.dispose();
});

test("Orca session/close stops a background child subagent", async () => {
  const { fake, bridge, childUpdates } = harness(undefined, {
    surface: "orca",
  });
  fake.subagentStopResponse = {
    stopped: true,
    kind: "background",
    task: { id: "task-1" },
  };
  await bridge.start();
  childUpdates.length = 0;
  fake.emit({
    type: "background.updated",
    task: {
      id: "task-1",
      toolCallId: "call-sub-1",
      description: "Find auth",
      kind: "subagent",
      status: "running",
    },
  });
  await flushEvents();
  childUpdates.length = 0;

  assert.equal(await bridge.closeChildSession("task-1"), true);
  const stopCall = fake.calls.find(
    (call) => call.method === "subagent.stop",
  );
  assert.deepEqual(stopCall?.params, { childId: "task-1" });
  assert.deepEqual(childUpdates, [
    {
      rootSessionId: "session-1",
      parentSessionId: "session-1",
      childSessionId: "task-1",
      label: "Find auth",
      type: "status",
      state: "stopped",
    },
  ]);

  assert.equal(await bridge.closeChildSession("task-1"), true);
  assert.equal(childUpdates.length, 1);
  await bridge.dispose();
});

test("Orca isolates and orders concurrent subagent child updates", async () => {
  const { fake, bridge, childUpdates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  childUpdates.length = 0;
  fake.snapshot("running", {
    entries: [
      toolEntry("sub-a", "spawn_subagent", {
        status: "Running",
        arguments: { description: "Child A", prompt: "A" },
      }),
      toolEntry("sub-b", "spawn_subagent", {
        status: "Running",
        arguments: { description: "Child B", prompt: "B" },
      }),
    ],
  });
  await flushEvents();

  const started = Date.now();
  const count = 40;
  for (let index = 0; index < count; index += 1) {
    fake.emit({
      type: "subagent.trace",
      callId: "sub-a",
      entry: {
        kind: "tool_call",
        id: `a-${index}`,
        name: "read_file",
        arguments: { path: `a-${index}.ts` },
      },
    });
    fake.emit({
      type: "subagent.trace",
      callId: "sub-b",
      entry: {
        kind: "tool_call",
        id: `b-${index}`,
        name: "read_file",
        arguments: { path: `b-${index}.ts` },
      },
    });
  }
  await flushEvents();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, `child updates took ${elapsed}ms`);
  assert.equal(childUpdates.length, count * 2);
  const a = childUpdates.filter((item) => item.childSessionId === "sub-a");
  const b = childUpdates.filter((item) => item.childSessionId === "sub-b");
  assert.equal(a.length, count);
  assert.equal(b.length, count);
  assert.deepEqual(
    a.map((item) => (item.update as JsonObject).toolCallId),
    Array.from({ length: count }, (_, index) => `sub-a:a-${index}`),
  );
  assert.deepEqual(
    b.map((item) => (item.update as JsonObject).toolCallId),
    Array.from({ length: count }, (_, index) => `sub-b:b-${index}`),
  );
  const firstChildOrder = childUpdates
    .slice(0, 4)
    .map((item) => item.childSessionId);
  assert.deepEqual(firstChildOrder, ["sub-a", "sub-b", "sub-a", "sub-b"]);
  await bridge.dispose();
});

test("Orca emits ACP plan document updates from plan tool results", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  updates.length = 0;
  const planText = [
    "# 审核详情开发计划",
    "",
    "## 1. 方案确认",
    "- [x] **P01 核对接口**：确认字段。",
    "- [ ] **F01 前端实现**：接入页面。依赖：P01。",
  ].join("\n");
  const running = toolEntry("plan-1", "create_plan", {
    status: "Running",
    arguments: { plan: planText },
  });
  fake.snapshot("running", { entries: [running] });
  await flushEvents();
  assert.deepEqual(
    updates.filter((update) => update.sessionUpdate === "plan"),
    [],
  );

  const completed = toolEntry("plan-1", "create_plan", {
    status: "Completed",
    arguments: { plan: planText },
    output: '{"path":".agents/plans/x.md","status":"ready"}',
  });
  fake.snapshot("running", { entries: [completed] });
  await flushEvents();
  const planUpdates = updates.filter(
    (update) => update.sessionUpdate === "plan",
  );
  assert.deepEqual(planUpdates, [
    {
      sessionUpdate: "plan",
      entries: [
        {
          content: "**P01 核对接口**：确认字段。",
          priority: "medium",
          status: "completed",
        },
        {
          content: "**F01 前端实现**：接入页面。依赖：P01。",
          priority: "medium",
          status: "pending",
        },
      ],
    },
  ]);

  fake.snapshot("running", { entries: [completed] });
  await flushEvents();
  assert.equal(
    updates.filter((update) => update.sessionUpdate === "plan").length,
    1,
  );

  const updated = toolEntry("plan-2", "update_plan", {
    status: "Completed",
    arguments: {
      plan: "# 审核详情开发计划\n\n## 2. 验证\n- [ ] **T01 测试**",
    },
  });
  fake.snapshot("running", { entries: [completed, updated] });
  await flushEvents();
  const allPlanUpdates = updates.filter(
    (update) => update.sessionUpdate === "plan",
  );
  assert.equal(allPlanUpdates.length, 2);
  assert.deepEqual(allPlanUpdates[1]?.entries, [
    {
      content: "**T01 测试**",
      priority: "medium",
      status: "pending",
    },
  ]);

  const failed = toolEntry("plan-3", "create_plan", {
    status: "Failed",
    arguments: { plan: "# 不会显示\n- [ ] 任务" },
  });
  fake.snapshot("running", { entries: [completed, updated, failed] });
  await flushEvents();
  assert.equal(
    updates.filter((update) => update.sessionUpdate === "plan").length,
    2,
  );
  await bridge.dispose();
});

test("Orca maps spawn_subagent to Task subagent cards and summaries", () => {
  const running = toolCallFromEntry(
    toolEntry("sub-1", "spawn_subagent", {
      status: "Running",
      action: "Subagent",
      target: "Find auth",
      arguments: {
        description: "Find auth",
        prompt: "Read src/auth.ts and locate authentication.",
      },
    }),
    0,
    "orca",
  );
  assert.equal(running?.name, "Task");
  assert.equal(running?.kind, "other");
  assert.equal(running?.title, "Subagent: Find auth");
  assert.deepEqual(running?.rawInput, {
    description: "Find auth",
    prompt: "Read src/auth.ts and locate authentication.",
    subagent_type: "explore",
  });
  assert.equal(running?.content, undefined);

  const summary = "Auth is implemented in src/auth.ts:12.";
  const completed = toolCallFromEntry(
    toolEntry("sub-2", "spawn_subagent", {
      status: "Completed",
      arguments: {
        description: "Find auth",
        prompt: "Read src/auth.ts",
        subagent_type: "explore",
      },
      output: JSON.stringify({
        mode: "foreground",
        subagentType: "explore",
        description: "Find auth",
        summary,
      }),
      detail: {
        kind: "subagent",
        description: "Find auth",
        subagentType: "explore",
        mode: "foreground",
        summary,
        trace: [],
      },
    }),
    0,
    "orca",
  );
  assert.equal(completed?.name, "Task");
  assert.deepEqual(completed?.content, [
    { type: "content", content: { type: "text", text: summary } },
  ]);
  assert.deepEqual(completed?.rawOutput, { mode: "foreground" });

  const failed = toolCallFromEntry(
    toolEntry("sub-3", "spawn_subagent", {
      status: "Failed",
      arguments: {
        description: "Find auth",
        prompt: "Read src/auth.ts",
      },
      error: "The explore subagent failed: upstream timeout",
      detail: {
        kind: "subagent",
        description: "Find auth",
        subagentType: "explore",
        mode: "foreground",
        error: "The explore subagent failed: upstream timeout",
      },
    }),
    0,
    "orca",
  );
  assert.equal(failed?.name, "Task");
  assert.equal(failed?.status, "failed");
  assert.deepEqual(failed?.content, [
    {
      type: "content",
      content: {
        type: "text",
        text: "The explore subagent failed: upstream timeout",
      },
    },
  ]);

  const empty = toolCallFromEntry(
    toolEntry("sub-4", "spawn_subagent", {
      status: "Completed",
      arguments: {
        description: "Find auth",
        prompt: "Read src/auth.ts",
      },
      output: JSON.stringify({
        mode: "foreground",
        subagentType: "explore",
        description: "Find auth",
        summary: "",
      }),
      detail: {
        kind: "subagent",
        description: "Find auth",
        subagentType: "explore",
        mode: "foreground",
        summary: "",
      },
    }),
    0,
    "orca",
  );
  assert.equal(empty?.name, "Task");
  assert.equal(empty?.content, undefined);

  const customType = toolCallFromEntry(
    toolEntry("sub-5", "spawn_subagent", {
      status: "Completed",
      arguments: {
        description: "Background research",
        prompt: "Inspect src",
        subagent_type: "custom-explorer",
        run_in_background: true,
      },
      detail: {
        kind: "subagent",
        description: "Background research",
        subagentType: "custom-explorer",
        mode: "background",
        taskId: "task-1",
        status: "running",
        summary: "",
      },
    }),
    0,
    "orca",
  );
  assert.equal(customType?.name, "Task");
  assert.deepEqual(customType?.rawInput, {
    description: "Background research",
    prompt: "Inspect src",
    subagent_type: "custom-explorer",
    run_in_background: true,
  });
  assert.deepEqual(customType?.content, [
    {
      type: "content",
      content: {
        type: "text",
        text: "Started background subagent (task task-1, status running).",
      },
    },
  ]);

  const legacy = toolCallFromEntry(
    toolEntry("sub-6", "spawn_subagent", {
      status: "Completed",
      detail: {
        kind: "subagent",
        description: "Legacy research",
        subagentType: "explore",
        mode: "foreground",
        summary: "Legacy summary",
      },
    }),
    0,
    "orca",
  );
  assert.equal(legacy?.name, "Task");
  assert.deepEqual(legacy?.rawInput, {
    description: "Legacy research",
    subagent_type: "explore",
  });
  assert.deepEqual(legacy?.content, [
    { type: "content", content: { type: "text", text: "Legacy summary" } },
  ]);

  const generic = toolCallFromEntry(
    toolEntry("sub-7", "spawn_subagent", {
      status: "Completed",
      arguments: {
        description: "Find auth",
        prompt: "Read src/auth.ts",
      },
      output: JSON.stringify({
        mode: "foreground",
        summary,
      }),
    }),
    0,
    "acp",
  );
  assert.equal(generic?.name, "spawn_subagent");
  assert.deepEqual(generic?.rawInput, {
    description: "Find auth",
    prompt: "Read src/auth.ts",
  });
  assert.deepEqual(generic?.content, [
    {
      type: "content",
      content: {
        type: "text",
        text: JSON.stringify({ mode: "foreground", summary }),
      },
    },
  ]);
});

test("Orca maps todo_write to the native TodoWrite task list", () => {
  const todos = [
    {
      id: "1",
      content: "Read the code",
      status: "completed",
    },
    {
      id: "2",
      content: "Update files",
      status: "in_progress",
      activeForm: "Updating files",
    },
    {
      id: "3",
      content: "Run tests",
      status: "pending",
    },
    {
      id: "4",
      content: "Drop obsolete step",
      status: "cancelled",
    },
  ];
  const args = { merge: true, todos };
  const entry = toolEntry("todo-1", "todo_write", {
    status: "Completed",
    action: "Todo",
    target: "4 todos",
    arguments: args,
    output: "Updated 4 todo(s):\n- [completed] 1: Read the code",
  });
  const call = toolCallFromEntry(entry, 0, "orca");
  assert.equal(call?.toolCallId, "todo-1");
  assert.equal(call?.name, "TodoWrite");
  assert.equal(call?.kind, "other");
  assert.equal(call?.status, "completed");
  assert.deepEqual(call?.rawInput, args);

  const generic = toolCallFromEntry(entry, 0, "acp");
  assert.equal(generic?.name, "todo_write");
  assert.deepEqual(generic?.rawInput, args);

  const cleared = toolCallFromEntry(
    toolEntry("todo-clear", "todo_write", {
      status: "Completed",
      action: "Todo",
      target: "0 todos",
      arguments: { todos: [] },
      output: "Cleared todos.",
    }),
    0,
    "orca",
  );
  assert.equal(cleared?.name, "TodoWrite");
  assert.deepEqual(cleared?.rawInput, { todos: [] });

  const legacy = toolCallFromEntry(
    toolEntry("todo-legacy", "todo_write", {
      status: "Completed",
      action: "Todo",
      target: "1 todo",
      detail: {
        kind: "todo",
        todos: [{ id: "1", content: "Inspect", status: "pending" }],
      },
    }),
    0,
    "orca",
  );
  assert.equal(legacy?.name, "TodoWrite");
  assert.deepEqual(legacy?.rawInput, {
    kind: "todo",
    todos: [{ id: "1", content: "Inspect", status: "pending" }],
  });
});

test("Orca maps browser and computer tool cards for generic display", () => {
  const browser = toolCallFromEntry(
    toolEntry("browser-1", "browser_bridge", {
      status: "Completed",
      action: "Browser",
      target: "open https://example.com",
      arguments: { action: "open", url: "https://example.com" },
    }),
    0,
    "orca",
  );
  assert.equal(browser?.name, "browser_bridge");
  assert.equal(browser?.kind, "other");
  assert.equal(browser?.title, "Browser open https://example.com");
  assert.equal(
    (browser?.rawInput as JsonObject).url,
    "https://example.com",
  );
  assert.equal(
    (browser?.rawInput as JsonObject).description,
    "Browser open https://example.com",
  );

  const cases: Array<[string, JsonObject, string, string]> = [
    ["computer_list", {}, "List windows", "read"],
    ["computer_observe", { window_id: "win-1" }, "Observe win-1", "read"],
    [
      "computer_screenshot",
      { window_id: "win-1" },
      "Screenshot win-1",
      "read",
    ],
    ["computer_focus", { window_id: "win-1" }, "Focus win-1", "other"],
    ["computer_launch", { app: "notepad" }, "Launch notepad", "other"],
    ["computer_act", { window_id: "win-1" }, "Act on win-1", "other"],
    ["computer_stop", {}, "Stop computer control", "other"],
  ];
  for (const [name, args, expectedTitle, expectedKind] of cases) {
    const call = toolCallFromEntry(
      toolEntry(`call-${name}`, name, {
        status: "Completed",
        action: "Computer",
        arguments: args,
      }),
      0,
      "orca",
    );
    assert.equal(call?.name, name);
    assert.equal(call?.kind, expectedKind);
    assert.equal(call?.title, expectedTitle);
    assert.equal((call?.rawInput as JsonObject).description, expectedTitle);
    for (const [key, value] of Object.entries(args)) {
      assert.deepEqual((call?.rawInput as JsonObject)[key], value);
    }
  }
});

test("Orca legacy and missing tool fields degrade to readable cards", () => {
  const legacySkill = toolCallFromEntry(
    {
      kind: "tool",
      runId: "legacy-run",
      tool: {
        id: "legacy-skill",
        name: "load_skill",
        action: "Skill",
        target: "pdf",
        status: "Completed",
        detail: { kind: "skill", name: "pdf" },
      },
    },
    0,
    "orca",
  );
  assert.equal(legacySkill?.name, "Skill");
  assert.equal(legacySkill?.kind, "read");
  assert.equal(legacySkill?.title, "Load skill: pdf");
  assert.deepEqual(legacySkill?.rawInput, { kind: "skill", name: "pdf" });

  const legacyDocument = toolCallFromEntry(
    toolEntry("legacy-doc", "extract_document_text", {
      status: "Completed",
      action: "Read",
      target: "docs/spec.pdf",
    }),
    0,
    "orca",
  );
  assert.equal(legacyDocument?.name, "Read");
  assert.equal(legacyDocument?.title, "Extract text: spec.pdf");
  assert.equal(Object.hasOwn(legacyDocument ?? {}, "rawInput"), false);

  const unknown = toolCallFromEntry(
    toolEntry("unknown-non-object", "custom_tool", {
      status: "Running",
      action: "Run",
      target: "custom target",
    }),
    0,
    "orca",
  );
  assert.equal(unknown?.name, "custom_tool");
  assert.equal(unknown?.kind, "other");
  assert.equal(unknown?.title, "custom target");
});

test("Orca permission requests omit title, carry callId and real arguments", () => {
  const approval = {
    id: "approval-1",
    callId: "call-1",
    tool: "run_command",
    action: "Run",
    target: "rm -rf build",
    reason: "destroys build output",
    arguments: {
      command: "rm -rf build",
      description: "Clean build output",
    },
    effectDigest: "digest-1",
  };
  const permission = permissionToolCallFromApproval(approval, "orca");
  assert.equal(permission.toolCallId, "call-1");
  assert.equal(permission.name, "run_command");
  assert.equal(permission.kind, "execute");
  assert.equal(permission.status, "pending");
  assert.equal(Object.hasOwn(permission, "title"), false);
  assert.deepEqual(permission.rawInput, approval.arguments);
  assert.deepEqual(permission.content, [
    {
      type: "content",
      content: { type: "text", text: "destroys build output" },
    },
  ]);

  const edit = permissionToolCallFromApproval(
    {
      ...approval,
      tool: "edit_file",
      arguments: {
        path: "a.py",
        old_text: "one",
        new_text: "two",
      },
    },
    "orca",
  );
  assert.equal(edit.name, "Edit");
  assert.equal(edit.title, "Edit");
  assert.deepEqual(edit.rawInput, {
    file_path: "a.py",
    old_string: "one",
    new_string: "two",
  });
  assert.deepEqual(edit.content, [
    {
      type: "content",
      content: { type: "text", text: "destroys build output" },
    },
    {
      type: "diff",
      path: "a.py",
      oldText: "one",
      newText: "two",
    },
  ]);

  const write = permissionToolCallFromApproval(
    {
      ...approval,
      tool: "write_file",
      arguments: { path: "b.txt", content: "hello" },
    },
    "orca",
  );
  assert.equal(write.name, "Write");
  assert.deepEqual(write.rawInput, {
    file_path: "b.txt",
    content: "hello",
  });
  assert.equal(Object.hasOwn(write, "title"), false);

  const generic = permissionToolCallFromApproval(approval, "acp");
  assert.equal(generic.toolCallId, "call-1");
  assert.equal(generic.name, "run_command");
  assert.equal(generic.title, "run_command Run rm -rf build");
  assert.deepEqual(generic.rawInput, approval.arguments);
});

test("Orca edit_file approval previews only safe existing-file edits", () => {
  const base = {
    id: "approval-edit",
    callId: "call-edit",
    tool: "edit_file",
    action: "Edit",
    target: "src/a.py",
    effectDigest: "digest-edit",
  };
  const oldText = "const a = 1;\nconst b = 2;\n";
  const newText = "const a = 1;\nconst b = 3;\n";
  const edit = permissionToolCallFromApproval(
    {
      ...base,
      arguments: { path: "src/a.py", old_text: oldText, new_text: newText },
    },
    "orca",
  );
  assert.equal(edit.title, "Edit");
  assert.deepEqual(edit.rawInput, {
    file_path: "src/a.py",
    old_string: oldText,
    new_string: newText,
  });
  assert.deepEqual(edit.content, [
    {
      type: "diff",
      path: "src/a.py",
      oldText,
      newText,
    },
  ]);

  const fallbacks: Array<Record<string, unknown>> = [
    { path: "a.py", old_text: "same", new_text: "same" },
    { path: "a.py", old_text: "", new_text: "new" },
    { path: "a.py", old_text: "old", new_text: "" },
    { path: "a.py", old_text: "a\tb", new_text: "a\u034f b" },
    { path: "a\nb.py", old_text: "old", new_text: "new" },
    { path: "a.py", old_text: "old", new_text: "x".repeat(33 * 1024) },
  ];
  for (const args of fallbacks) {
    const fallback = permissionToolCallFromApproval(
      { ...base, arguments: args },
      "orca",
    );
    assert.equal(fallback.name, "Edit");
    assert.equal(Object.hasOwn(fallback, "title"), false);
    assert.equal(Object.hasOwn(fallback, "content"), false);
    assert.deepEqual(fallback.rawInput, {
      file_path: args.path,
      old_string: args.old_text,
      new_string: args.new_text,
    });
  }

  const unsafeLabel = permissionToolCallFromApproval(
    {
      ...base,
      arguments: {
        path: "add notes.txt",
        old_text: "old",
        new_text: "new",
      },
    },
    "orca",
  );
  assert.equal(unsafeLabel.title, "add notes.txt");
  assert.deepEqual(unsafeLabel.content, [
    {
      type: "diff",
      path: "add notes.txt",
      oldText: "old",
      newText: "new",
    },
  ]);

  const appended = permissionToolCallFromApproval(
    {
      ...base,
      arguments: {
        path: "a.md",
        old_text: "hello",
        new_text: "hello\n\n## 快速排序\n```go\npackage main\n```\n",
      },
    },
    "orca",
  );
  assert.equal(appended.title, "Edit");
  assert.deepEqual(appended.content, [
    {
      type: "diff",
      path: "a.md",
      oldText: "hello",
      newText: "hello\n\n## 快速排序\n```go\npackage main\n```\n",
    },
  ]);

  const generic = permissionToolCallFromApproval(
    {
      ...base,
      reason: "changes source",
      arguments: { path: "src/a.py", old_text: oldText, new_text: newText },
    },
    "acp",
  );
  assert.equal(generic.title, "edit_file Edit src/a.py");
  assert.deepEqual(generic.rawInput, {
    path: "src/a.py",
    old_text: oldText,
    new_text: newText,
  });
  assert.deepEqual(generic.content, [
    {
      type: "content",
      content: { type: "text", text: "changes source" },
    },
  ]);
});

test("bridge emits readable Orca tool cards for remaining tool groups", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  updates.length = 0;
  fake.snapshot("running", {
    entries: [
      toolEntry("skill-1", "load_skill", {
        status: "Completed",
        action: "Skill",
        target: "pdf",
        arguments: { name: "pdf" },
        output: '{"ok":true,"name":"pdf"}',
      }),
      toolEntry("doc-1", "extract_document_text", {
        status: "Completed",
        action: "Read",
        target: "docs/spec.pdf",
        arguments: { path: "docs/spec.pdf" },
      }),
      toolEntry("ask-1", "ask_user", {
        status: "Completed",
        action: "Ask",
        target: "1 question",
        arguments: {
          questions: [{ id: "q1", question: "Continue?" }],
        },
      }),
      toolEntry("plan-1", "create_plan", {
        status: "Completed",
        action: "Plan",
        target: "计划",
        arguments: { plan: "# 计划\n步骤" },
      }),
      toolEntry("todo-1", "todo_write", {
        status: "Completed",
        action: "Todo",
        target: "1 todo",
        arguments: {
          todos: [
            { id: "1", content: "测试", status: "in_progress" },
          ],
        },
      }),
    ],
  });
  await flushEvents();
  const emitted = toolUpdates(updates);
  assert.equal(emitted.length, 5);
  const byId = new Map(emitted.map((update) => [update.toolCallId, update]));
  assert.equal(byId.get("skill-1")?.name, "Skill");
  assert.equal(byId.get("skill-1")?.title, "Load skill: pdf");
  assert.deepEqual(byId.get("skill-1")?.rawInput, {
    name: "pdf",
    description: "pdf",
  });
  assert.equal(byId.get("doc-1")?.name, "Read");
  assert.equal(byId.get("doc-1")?.title, "Extract text: spec.pdf");
  assert.equal(byId.get("ask-1")?.title, "Ask user: Continue?");
  assert.equal(byId.get("ask-1")?.rawInput && (byId.get("ask-1")?.rawInput as JsonObject).description, "Continue?");
  assert.equal(byId.get("plan-1")?.name, "CreatePlan");
  assert.equal(byId.get("plan-1")?.title, "Create plan: 计划");
  assert.equal(byId.get("todo-1")?.name, "TodoWrite");
  assert.equal(byId.get("todo-1")?.kind, "other");
  assert.deepEqual(byId.get("todo-1")?.rawInput, {
    todos: [{ id: "1", content: "测试", status: "in_progress" }],
  });
  await bridge.dispose();
});

test("bridge streams structured tool updates and locks the terminal state", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  fake.snapshot("running", {
    entries: [
      toolEntry("call-1", "run_command", {
        status: "Running",
        target: "ls",
        arguments: { command: "ls" },
      }),
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  let emitted = toolUpdates(updates);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.sessionUpdate, "tool_call");
  assert.equal(emitted[0]?.name, "run_command");
  assert.equal(emitted[0]?.status, "in_progress");
  assert.deepEqual(emitted[0]?.rawInput, { command: "ls" });

  fake.snapshot("running", {
    entries: [
      toolEntry("call-1", "run_command", {
        status: "Running",
        target: "ls",
        arguments: { command: "ls", description: "List files" },
        output: "partial",
      }),
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  emitted = toolUpdates(updates);
  assert.equal(emitted.length, 2);
  assert.equal(emitted[1]?.sessionUpdate, "tool_call_update");
  assert.equal(emitted[1]?.status, "in_progress");
  assert.deepEqual(emitted[1]?.rawInput, {
    command: "ls",
    description: "List files",
  });
  assert.deepEqual(emitted[1]?.content, [
    {
      type: "content",
      content: { type: "text", text: "partial" },
    },
  ]);

  fake.snapshot("running", {
    entries: [
      toolEntry("call-1", "run_command", {
        status: "Completed",
        target: "ls",
        arguments: { command: "ls", description: "List files" },
        output: "done",
        error: null,
        exitCode: 0,
      }),
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  emitted = toolUpdates(updates);
  assert.equal(emitted.length, 3);
  assert.equal(emitted[2]?.sessionUpdate, "tool_call_update");
  assert.equal(emitted[2]?.status, "completed");
  assert.deepEqual(emitted[2]?.rawInput, {
    command: "ls",
    description: "List files",
  });
  assert.deepEqual(emitted[2]?.content, [
    {
      type: "content",
      content: { type: "text", text: "done" },
    },
  ]);
  assert.deepEqual(emitted[2]?.rawOutput, { exitCode: 0 });

  const terminalCount = updates.length;
  fake.snapshot("running", {
    entries: [
      toolEntry("call-1", "run_command", {
        status: "Running",
        target: "ls",
        arguments: { command: "ls", description: "List files" },
        output: "stale",
      }),
    ],
  });
  fake.snapshot("running", {
    entries: [
      toolEntry("call-1", "run_command", {
        status: "Completed",
        target: "ls",
        arguments: { command: "ls", description: "List files" },
        output: "done",
        error: null,
        exitCode: 0,
      }),
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(updates.length, terminalCount);
});

test("tool.output events are throttled and replaced by terminal payload", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  const args = { command: "build", description: "Build project" };
  fake.snapshot("running", {
    entries: [
      toolEntry("call-stream", "run_command", {
        status: "Running",
        target: "build",
        arguments: args,
      }),
    ],
  });
  await flushEvents();
  assert.equal(toolUpdates(updates).length, 1);
  updates.length = 0;

  fake.emit({
    type: "tool.output",
    toolCallId: "call-stream",
    stdout: "a",
  });
  fake.emit({
    type: "tool.output",
    toolCallId: "call-stream",
    stdout: "b",
  });
  fake.emit({
    type: "tool.output",
    toolCallId: "call-stream",
    stderr: "err",
  });
  assert.equal(toolUpdates(updates).length, 0);
  await new Promise((resolve) =>
    setTimeout(resolve, TOOL_OUTPUT_FLUSH_INTERVAL_MS + 40),
  );
  const partial = toolUpdates(updates);
  assert.equal(partial.length, 1);
  assert.equal(partial[0]?.sessionUpdate, "tool_call_update");
  assert.equal(partial[0]?.toolCallId, "call-stream");
  assert.equal(partial[0]?.status, "in_progress");
  assert.deepEqual(partial[0]?.content, [
    {
      type: "content",
      content: { type: "text", text: "aberr" },
    },
  ]);

  updates.length = 0;
  fake.snapshot("running", {
    entries: [
      toolEntry("call-stream", "run_command", {
        status: "Completed",
        target: "build",
        arguments: args,
        output: "final output",
        error: null,
        exitCode: 0,
      }),
    ],
  });
  await flushEvents();
  const terminal = toolUpdates(updates);
  assert.equal(terminal.length, 1);
  assert.equal(terminal[0]?.status, "completed");
  assert.deepEqual(terminal[0]?.content, [
    {
      type: "content",
      content: { type: "text", text: "final output" },
    },
  ]);
  assert.deepEqual(terminal[0]?.rawOutput, { exitCode: 0 });

  const terminalCount = updates.length;
  fake.emit({
    type: "tool.output",
    toolCallId: "call-stream",
    stdout: "late",
  });
  fake.snapshot("running", {
    entries: [
      toolEntry("call-stream", "run_command", {
        status: "Running",
        target: "build",
        arguments: args,
        output: "stale",
      }),
    ],
  });
  await new Promise((resolve) =>
    setTimeout(resolve, TOOL_OUTPUT_FLUSH_INTERVAL_MS + 30),
  );
  assert.equal(updates.length, terminalCount);
  await bridge.dispose();
});

test("streamed tool output is bounded and coalesces rapid chunks", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  fake.snapshot("running", {
    entries: [
      toolEntry("call-long", "run_command", {
        status: "Running",
        target: "log",
        arguments: { command: "log", description: "Log output" },
      }),
    ],
  });
  await flushEvents();
  updates.length = 0;
  const chunk = "x".repeat(100);
  for (let index = 0; index < 400; index += 1) {
    fake.emit({
      type: "tool.output",
      toolCallId: "call-long",
      stdout: chunk,
    });
  }
  fake.emit({
    type: "tool.output",
    toolCallId: "call-long",
    stdout: "TAIL",
  });
  await new Promise((resolve) =>
    setTimeout(resolve, TOOL_OUTPUT_FLUSH_INTERVAL_MS + 40),
  );
  const emitted = toolUpdates(updates);
  assert.equal(emitted.length, 1);
  const content = emitted[0]?.content as Array<{
    content?: { text?: string };
  }>;
  const text = String(content?.[0]?.content?.text ?? "");
  assert.equal(text.length, MAX_STREAMED_TOOL_OUTPUT_CHARS);
  assert.equal(text.endsWith("TAIL"), true);
  await bridge.dispose();
});

test("identical running snapshot payloads do not emit duplicate updates", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  const entry = toolEntry("call-dup", "run_command", {
    status: "Running",
    arguments: { command: "sleep 1", description: "Wait" },
  });
  fake.snapshot("running", { entries: [entry] });
  await new Promise((resolve) => setImmediate(resolve));
  const count = toolUpdates(updates).length;
  fake.snapshot("running", { entries: [entry] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(toolUpdates(updates).length, count);
});

test("resume snapshot seeds historical tools without replaying them", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  const oldTool = toolEntry("old-tool", "run_command", {
    status: "Completed",
    arguments: { command: "old" },
    output: "old output",
    error: null,
    exitCode: 0,
    mode: "foreground",
  });
  fake.openSnapshot = {
    phase: "idle",
    entries: [oldTool],
    pendingApprovals: [],
    pendingQuestions: [],
    queuedMessages: [],
    backgroundTasks: [],
    computerSession: null,
    error: null,
    approvalMode: "manual",
  };
  await bridge.start({ resume: true });
  fake.snapshot("running", {
    entries: [
      oldTool,
      toolEntry("new-tool", "run_command", {
        status: "Running",
        arguments: { command: "new", description: "New command" },
      }),
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  const emitted = toolUpdates(updates);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.sessionUpdate, "tool_call");
  assert.equal(emitted[0]?.toolCallId, "new-tool");
});

test("long terminal tool history is skipped quickly on later snapshots", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  const historical = Array.from({ length: 400 }, (_, index) =>
    toolEntry(`old-${index}`, "run_command", {
      status: "Completed",
      arguments: {
        command: `echo ${index}`,
        description: "x".repeat(1000),
      },
      output: "y".repeat(1000),
      error: null,
      exitCode: 0,
    }),
  );
  fake.openSnapshot = {
    phase: "idle",
    entries: historical,
    pendingApprovals: [],
    pendingQuestions: [],
    queuedMessages: [],
    backgroundTasks: [],
    computerSession: null,
    error: null,
    approvalMode: "manual",
  };
  await bridge.start({ resume: true });
  const started = performance.now();
  for (let frame = 0; frame < 10; frame += 1) {
    fake.snapshot("running", {
      entries: [
        ...historical,
        toolEntry("newer", "run_command", {
          status: "Running",
          arguments: { command: "now", description: "Now" },
        }),
      ],
    });
    await new Promise((resolve) => setImmediate(resolve));
  }
  const elapsed = performance.now() - started;
  assert.equal(toolUpdates(updates).length, 1);
  assert.deepEqual(
    toolUpdates(updates).map((update) => update.toolCallId),
    ["newer"],
  );
  assert.ok(elapsed < 1000, `long history took ${elapsed.toFixed(1)}ms`);
});


function backgroundCommandTask(
  overrides: Partial<BackgroundTask> = {},
): BackgroundTask {
  return {
    id: "task-1",
    kind: "command",
    description: "Build frontend",
    status: "completed",
    summary: null,
    error: null,
    exitCode: 0,
    outputPath: "/ws/.agents/background/task-1.log",
    ...overrides,
  };
}

function messageUpdates(updates: JsonObject[]): JsonObject[] {
  return updates.filter(
    (update) => update.sessionUpdate === "agent_message_chunk",
  );
}

function messageText(update: JsonObject | undefined): string {
  const content = update?.content;
  return content &&
    typeof content === "object" &&
    !Array.isArray(content) &&
    typeof (content as JsonObject).text === "string"
    ? String((content as JsonObject).text)
    : "";
}

test("Orca approval resolves with approvalId while permission uses callId", async () => {
  const { fake, bridge, permissions } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  const pending = bridge.prompt("clean build");
  await new Promise((resolve) => setImmediate(resolve));
  fake.snapshot("waiting_approval", {
    pendingApprovals: [
      {
        id: "approval-1",
        callId: "call-1",
        tool: "run_command",
        action: "Run",
        target: "rm -rf build",
        reason: "destroys build output",
        arguments: {
          command: "rm -rf build",
          description: "Clean build output",
        },
        effectDigest: "digest-1",
        allowAlways: {
          kind: "mode",
          mode: "accept-write",
          label: "Allow all edits",
        },
      },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(permissions.length, 1);
  const permission = permissions[0] ?? {};
  assert.equal(permission.toolCallId, "call-1");
  assert.equal(permission.name, "run_command");
  assert.equal(permission.kind, "execute");
  assert.equal(Object.hasOwn(permission, "title"), false);
  assert.deepEqual(permission.rawInput, {
    command: "rm -rf build",
    description: "Clean build output",
  });
  assert.deepEqual(permission.options, [
    "allow_once",
    "allow_always",
    "reject_once",
  ]);
  const resolve = fake.calls.find(
    (call) => call.method === "approval.resolve",
  );
  assert.equal(resolve?.params.approvalId, "approval-1");
  assert.equal(resolve?.params.approved, true);
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
});

test("Orca surfaces background command lifecycle as one terminal notice", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  updates.length = 0;
  const launchEntry = toolEntry("bg-1", "run_command", {
    status: "Completed",
    arguments: { command: "npm run build", description: "Build frontend" },
    output: "mode: background\ntask_id: task-1\nstatus: running",
    error: null,
    mode: "background",
    taskId: "task-1",
    logPath: "/ws/.agents/background/task-1.log",
    detail: {
      kind: "io",
      input: "npm run build",
      output: "mode: background\ntask_id: task-1\nstatus: running",
      mode: "background",
      taskId: "task-1",
      logPath: "/ws/.agents/background/task-1.log",
      status: "running",
    },
  });
  fake.snapshot("running", { entries: [launchEntry] });
  await flushEvents();
  const launch = toolUpdates(updates)[0];
  assert.equal(launch?.title, "Background: Build frontend");
  assert.equal(launch?.status, "completed");
  assert.deepEqual(launch?.rawOutput, {
    mode: "background",
    taskId: "task-1",
    logPath: "/ws/.agents/background/task-1.log",
    status: "running",
  });
  updates.length = 0;

  const running = backgroundCommandTask({
    status: "running",
    summary: null,
    exitCode: null,
    startedAt: 100,
  });
  fake.emit({ type: "background.updated", task: running });
  await flushEvents();
  assert.equal(messageUpdates(updates).length, 0);

  const completed = backgroundCommandTask({
    status: "completed",
    exitCode: 0,
    summary: "built ok",
    completedAt: 200,
  });
  fake.emit({ type: "background.updated", task: completed });
  await flushEvents();
  const notices = messageUpdates(updates);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.messageId, "background-task:task-1");
  const text = messageText(notices[0]);
  assert.match(text, /^Background command completed: Build frontend/);
  assert.match(text, /Task: task-1 · exit code 0/);
  assert.match(text, /Output tail:\nbuilt ok/);
  assert.match(text, /Log: \/ws\/\.agents\/background\/task-1\.log/);

  updates.length = 0;
  fake.emit({ type: "background.updated", task: completed });
  fake.snapshot("idle", {
    entries: [
      launchEntry,
      {
        kind: "task-notification",
        id: "notice-1",
        runId: "run-1",
        tasks: [
          {
            id: "task-1",
            description: "Build frontend",
            status: "completed",
            kind: "command",
            exitCode: 0,
            summary: "built ok",
            error: null,
            logPath: "/ws/.agents/background/task-1.log",
          },
        ],
      },
    ],
    backgroundTasks: [completed],
  });
  await flushEvents();
  assert.equal(messageUpdates(updates).length, 0);
  await bridge.dispose();
});

test("Orca background notices cover failed, cancelled and interrupted commands", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  updates.length = 0;
  fake.emit({
    type: "background.updated",
    task: backgroundCommandTask({
      id: "task-fail",
      description: "Run tests",
      status: "failed",
      exitCode: 2,
      summary: "2 failed",
    }),
  });
  fake.emit({
    type: "background.updated",
    task: backgroundCommandTask({
      id: "task-cancel",
      description: "Dev server",
      status: "cancelled",
      exitCode: null,
      summary: null,
      error: "Cancelled by the user.",
    }),
  });
  fake.emit({
    type: "background.updated",
    task: backgroundCommandTask({
      id: "task-stop",
      description: "Upload artifacts",
      status: "interrupted",
      exitCode: null,
      summary: null,
      error: "The sidecar stopped before this command finished.",
    }),
  });
  await flushEvents();
  const notices = messageUpdates(updates);
  assert.deepEqual(
    notices.map((update) => update.messageId),
    [
      "background-task:task-fail",
      "background-task:task-cancel",
      "background-task:task-stop",
    ],
  );
  assert.match(messageText(notices[0]), /^Background command failed: Run tests/);
  assert.match(messageText(notices[0]), /Task: task-fail · exit code 2/);
  assert.match(messageText(notices[0]), /Output tail:\n2 failed/);
  assert.match(
    messageText(notices[1]),
    /^Background command cancelled: Dev server/,
  );
  assert.match(messageText(notices[1]), /Error: Cancelled by the user\./);
  assert.match(
    messageText(notices[2]),
    /^Background command interrupted: Upload artifacts/,
  );
  assert.match(
    messageText(notices[2]),
    /The sidecar stopped before this command finished\./,
  );
  await bridge.dispose();
});

test("Orca reconciles terminal background commands from snapshots and task notifications", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  await bridge.start();
  updates.length = 0;
  fake.snapshot("running", {
    backgroundTasks: [
      backgroundCommandTask({
        id: "task-snap",
        description: "Migrate DB",
        status: "failed",
        exitCode: 1,
        summary: "migration failed",
        outputPath: "/ws/migrate.log",
      }),
    ],
  });
  await flushEvents();
  assert.equal(messageUpdates(updates).length, 1);
  assert.equal(
    messageUpdates(updates)[0]?.messageId,
    "background-task:task-snap",
  );
  assert.match(
    messageText(messageUpdates(updates)[0]),
    /Output tail:\nmigration failed/,
  );
  updates.length = 0;
  fake.snapshot("running", {
    backgroundTasks: [
      backgroundCommandTask({
        id: "task-snap",
        description: "Migrate DB",
        status: "failed",
        exitCode: 1,
        summary: "migration failed",
        outputPath: "/ws/migrate.log",
      }),
    ],
  });
  await flushEvents();
  assert.equal(messageUpdates(updates).length, 0);

  updates.length = 0;
  const notificationEntry: TimelineEntry = {
    kind: "task-notification",
    id: "notice-task-note",
    runId: "run-1",
    tasks: [
      {
        id: "task-note",
        description: "Upload artifacts",
        status: "completed",
        kind: "command",
        exitCode: 0,
        summary: "uploaded",
        error: null,
        logPath: "/ws/upload.log",
      },
    ],
  };
  fake.snapshot("running", { entries: [notificationEntry] });
  await flushEvents();
  assert.equal(messageUpdates(updates).length, 1);
  assert.equal(
    messageUpdates(updates)[0]?.messageId,
    "background-task:task-note",
  );
  assert.match(messageText(messageUpdates(updates)[0]), /Log: \/ws\/upload\.log/);
  updates.length = 0;
  fake.snapshot("running", { entries: [notificationEntry] });
  await flushEvents();
  assert.equal(messageUpdates(updates).length, 0);
  await bridge.dispose();
});

test("Orca resume restores background command state without replaying old notices", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "orca",
  });
  const oldTool = toolEntry("bg-old", "run_command", {
    status: "Completed",
    arguments: { command: "echo old", description: "Old command" },
    output: "mode: background\ntask_id: task-old\nstatus: running",
    error: null,
    mode: "background",
    taskId: "task-old",
    logPath: "/ws/old.log",
  });
  fake.openSnapshot = {
    phase: "idle",
    entries: [
      oldTool,
      {
        kind: "task-notification",
        id: "notice-old",
        tasks: [
          {
            id: "task-old",
            description: "Old command",
            status: "completed",
            kind: "command",
            logPath: "/ws/old.log",
          },
        ],
      },
    ],
    pendingApprovals: [],
    pendingQuestions: [],
    queuedMessages: [],
    backgroundTasks: [
      backgroundCommandTask({
        id: "task-old",
        description: "Old command",
        status: "completed",
        summary: "old output",
        outputPath: "/ws/old.log",
      }),
      backgroundCommandTask({
        id: "task-done",
        description: "Offline build",
        status: "failed",
        exitCode: 3,
        summary: "offline tail",
        outputPath: "/ws/offline.log",
      }),
      backgroundCommandTask({
        id: "task-live",
        description: "Live build",
        status: "running",
        exitCode: null,
        summary: null,
        outputPath: "/ws/live.log",
      }),
    ],
    computerSession: null,
    error: null,
    approvalMode: "manual",
  };
  await bridge.start({ resume: true, reportUsage: false });
  await flushEvents();
  assert.equal(updates.length, 0);
  await bridge.announceSession();
  await flushEvents();
  const resumed = messageUpdates(updates);
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0]?.messageId, "background-task:task-done");
  assert.match(messageText(resumed[0]), /^Background command failed: Offline build/);
  assert.match(messageText(resumed[0]), /Task: task-done · exit code 3/);
  assert.match(messageText(resumed[0]), /Output tail:\noffline tail/);
  assert.match(messageText(resumed[0]), /Log: \/ws\/offline\.log/);

  updates.length = 0;
  fake.emit({
    type: "background.updated",
    task: backgroundCommandTask({
      id: "task-live",
      description: "Live build",
      status: "completed",
      exitCode: 0,
      summary: "live done",
      outputPath: "/ws/live.log",
    }),
  });
  await flushEvents();
  const live = messageUpdates(updates);
  assert.equal(live.length, 1);
  assert.equal(live[0]?.messageId, "background-task:task-live");
  assert.match(messageText(live[0]), /^Background command completed: Live build/);
  await bridge.dispose();
});

test("non-Orca surfaces keep background commands out of assistant messages", async () => {
  const { fake, bridge, updates } = harness(undefined, {
    surface: "acp",
  });
  await bridge.start();
  updates.length = 0;
  fake.emit({
    type: "background.updated",
    task: backgroundCommandTask({ id: "task-1" }),
  });
  fake.snapshot("idle", {
    backgroundTasks: [backgroundCommandTask({ id: "task-2" })],
    entries: [
      {
        kind: "task-notification",
        id: "notice-1",
        tasks: [
          {
            id: "task-3",
            kind: "command",
            description: "Build",
            status: "completed",
          },
        ],
      },
    ],
  });
  await flushEvents();
  assert.equal(messageUpdates(updates).length, 0);
  await bridge.dispose();
});

test("routes custom command prompts and prefers them over same-name skills", async () => {
  const { fake, bridge, updates } = harness();
  fake.skillsList = {
    skills: [
      { name: "review", description: "Skill review" },
      { name: "my-skill", description: "Does useful things" },
    ],
  };
  fake.skillsLoad = {
    ok: true,
    name: "review",
    description: "Skill review",
    body: "SKILL BODY",
    skill_path: "/tmp/skills/review",
  };
  fake.commandsList = {
    commands: [
      {
        name: "review",
        description: "Review a change",
        argumentHint: "[path]",
      },
      { name: "plain", description: "Plain command" },
      { name: "compact", description: "Shadow builtin" },
    ],
  };
  fake.commandsLoad = {
    ok: true,
    name: "review",
    description: "Review a change",
    body: "Review $1 using $ARGUMENTS.",
    command_path: "/tmp/commands/review.md",
  };
  await bridge.start();

  const runPrompt = async (text: string): Promise<string> => {
    const pending = bridge.prompt(text);
    await flushEvents();
    fake.snapshot("running");
    fake.snapshot("idle");
    return await pending;
  };

  const advertised = commandUpdates(updates)
    .at(-1)
    ?.availableCommands as JsonObject[];
  const names = advertised.map((command) => command.name);
  assert.deepEqual(names, [
    "compact",
    "rename",
    "context",
    "plan",
    "review",
    "plain",
    "my-skill",
  ]);
  const review = advertised.find((command) => command.name === "review");
  assert.equal(review?.description, "Review a change");
  assert.deepEqual(review?.input, { hint: "[path]" });

  assert.equal(await runPrompt("/review src/app.ts"), "end_turn");
  let start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  let sent = String(start?.params.prompt ?? "");
  assert.equal(sent.includes("The user invoked custom command `review`."), true);
  assert.equal(sent.includes("Review src/app.ts using src/app.ts."), true);
  assert.equal(sent.includes("SKILL BODY"), false);
  assert.equal(start?.params.displayText, "/review src/app.ts");
  const load = fake.calls.find((entry) => entry.method === "commands.load");
  assert.deepEqual(load?.params, {
    workspaceRoot: "/tmp/ling-acp-test",
    name: "review",
  });

  fake.commandsLoad = {
    ok: true,
    name: "plain",
    description: "Plain command",
    body: "Plain instructions.",
  };
  assert.equal(await runPrompt("/plain do it"), "end_turn");
  start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  sent = String(start?.params.prompt ?? "");
  assert.equal(sent.includes("User arguments:\ndo it"), true);
  assert.equal(sent.includes("Plain instructions."), true);

  assert.equal(await runPrompt("/my-skill hi"), "end_turn");
  start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  sent = String(start?.params.prompt ?? "");
  assert.equal(sent.includes("SKILL BODY"), true);
  assert.equal(sent.includes("User arguments:\nhi"), true);

  const startsBeforeMissing = fake.calls.filter(
    (entry) => entry.method === "session.start",
  ).length;
  fake.commandsLoad = {
    ok: false,
    message: 'command "plain" not found',
  };
  assert.equal(await bridge.prompt("/plain x"), "refusal");
  assert.equal(
    fake.calls.filter((entry) => entry.method === "session.start").length,
    startsBeforeMissing,
  );
  assert.equal(
    updates.some(
      (update) =>
        update.sessionUpdate === "agent_message_chunk" &&
        String((update.content as JsonObject).text).includes(
          'command "plain" not found',
        ),
    ),
    true,
  );
  await bridge.dispose();
});

test("keeps skills working when custom commands RPC is unavailable", async () => {
  const { fake, bridge, updates } = harness();
  fake.skillsList = {
    skills: [{ name: "my-skill", description: "Does useful things" }],
  };
  fake.skillsLoad = {
    ok: true,
    name: "my-skill",
    description: "Does useful things",
    body: "SKILL BODY",
  };
  fake.commandsError = new Error("method not found");
  await bridge.start();
  const advertised = commandUpdates(updates)
    .at(-1)
    ?.availableCommands as JsonObject[];
  assert.deepEqual(
    advertised.map((command) => command.name),
    ["compact", "rename", "context", "plan", "my-skill"],
  );
  const pending = bridge.prompt("/my-skill hi");
  await flushEvents();
  fake.snapshot("running");
  fake.snapshot("idle");
  assert.equal(await pending, "end_turn");
  const start = fake.calls
    .filter((entry) => entry.method === "session.start")
    .at(-1);
  assert.equal(String(start?.params.prompt ?? "").includes("SKILL BODY"), true);
  await bridge.dispose();
});
