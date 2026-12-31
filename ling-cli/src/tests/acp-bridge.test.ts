import assert from "node:assert/strict";
import test from "node:test";

import { AcpSessionBridge, type SidecarLike } from "../acp/bridge.js";
import { acpModelEntries } from "../acp/models.js";
import type { CliOptions, LingConfig } from "../config.js";
import type { JsonObject, SessionSnapshot, UiEvent } from "../types.js";

class FakeSidecar implements SidecarLike {
  readonly calls: Array<{ method: string; params: JsonObject }> = [];
  private readonly listeners: Array<(event: UiEvent) => void> = [];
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
  permissions: JsonObject[];
  elicitations: JsonObject[];
  configChanges: number[];
}

interface HarnessOptions {
  supportElicitation?: boolean;
  elicitationResponse?: unknown;
  config?: LingConfig;
}

function harness(
  respond: (options: JsonObject[]) => JsonObject | null = () => ({
    outcome: { outcome: "selected", optionId: "allow_once" },
  }),
  harnessOptions: HarnessOptions = {},
): Harness {
  const fake = new FakeSidecar();
  const updates: JsonObject[] = [];
  const permissions: JsonObject[] = [];
  const elicitations: JsonObject[] = [];
  const configChanges: number[] = [];
  const bridge = new AcpSessionBridge({
    surface: "acp",
    sessionId: "session-1",
    cwd: "/tmp/ling-acp-test",
    config: harnessOptions.config ?? config,
    options,
    notify: (method, params) => {
      if (method === "session/update") {
        const update = (params as JsonObject).update;
        updates.push((update as JsonObject | undefined) ?? (params as JsonObject));
      }
    },
    requestPermission: async (_sessionId, toolCall, permissionOptions) => {
      permissions.push({
        toolCallId: toolCall.toolCallId,
        options: permissionOptions.map((option) => option.kind),
      });
      return respond(permissionOptions as unknown as JsonObject[]);
    },
    supportsFormElicitation: () => harnessOptions.supportElicitation === true,
    requestElicitation: async (form) => {
      elicitations.push(form as unknown as JsonObject);
      return (harnessOptions.elicitationResponse ?? {
        action: "accept",
        content: {},
      }) as JsonObject;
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
    permissions,
    elicitations,
    configChanges,
  };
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
