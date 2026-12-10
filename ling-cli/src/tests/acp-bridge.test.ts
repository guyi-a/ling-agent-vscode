import assert from "node:assert/strict";
import test from "node:test";

import { AcpSessionBridge, type SidecarLike } from "../acp/bridge.js";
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

interface Harness {
  fake: FakeSidecar;
  bridge: AcpSessionBridge;
  updates: JsonObject[];
  permissions: JsonObject[];
}

function harness(
  respond: (options: JsonObject[]) => JsonObject | null = () => ({
    outcome: { outcome: "selected", optionId: "allow_once" },
  }),
): Harness {
  const fake = new FakeSidecar();
  const updates: JsonObject[] = [];
  const permissions: JsonObject[] = [];
  const bridge = new AcpSessionBridge({
    sessionId: "session-1",
    cwd: "/tmp/ling-acp-test",
    config,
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
    log: () => undefined,
    createClient: () => fake,
  });
  return { fake, bridge, updates, permissions };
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
