import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { AcpServer } from "../acp/index.js";
import type { SidecarLike } from "../acp/bridge.js";
import type { CliOptions, LingConfig } from "../config.js";
import type { JsonObject, UiEvent } from "../types.js";

const config: LingConfig = { apiKey: "test-key", model: "deepseek-flash" };
const options: CliOptions = {
  workspace: "/tmp/ling-acp-replay",
  mode: "manual",
  effort: "low",
  resume: false,
  check: false,
  noColor: true,
  help: false,
  version: false,
};

interface ReplayFixture {
  commands: JsonObject[];
  usage: JsonObject;
  events: UiEvent[];
  compactionEvents: UiEvent[];
}

async function loadFixture(): Promise<ReplayFixture> {
  const path = fileURLToPath(
    new URL("../../src/tests/fixtures/acp-session-replay.json", import.meta.url),
  );
  return JSON.parse(await readFile(path, "utf8")) as ReplayFixture;
}

class ReplaySidecar implements SidecarLike {
  readonly calls: Array<{ method: string; params: JsonObject }> = [];
  private readonly listeners: Array<(event: UiEvent) => void> = [];

  constructor(private readonly fixture: ReplayFixture) {}

  async start(): Promise<void> {}

  async call<T = unknown>(
    method: string,
    params: JsonObject = {},
  ): Promise<T> {
    this.calls.push({ method, params });
    switch (method) {
      case "initialize":
        return { protocolVersion: 1 } as T;
      case "session.new":
        return {} as T;
      case "session.start":
        this.replay(this.fixture.events);
        return { accepted: true } as T;
      case "session.compact":
        this.replay(this.fixture.compactionEvents);
        return {
          accepted: true,
          compactionId: "cmp-replay",
        } as T;
      case "session.delete":
        return { deleted: true } as T;
      case "skills.list":
        return { skills: [] } as T;
      case "commands.list":
        return { commands: this.fixture.commands } as T;
      case "session.contextUsage":
        return this.fixture.usage as T;
      default:
        return {} as T;
    }
  }

  private replay(events: readonly UiEvent[]): void {
    const queue = [...events];
    const emitNext = (): void => {
      const event = queue.shift();
      if (!event) {
        return;
      }
      for (const listener of [...this.listeners]) {
        listener(event);
      }
      setImmediate(emitNext);
    };
    setImmediate(emitNext);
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

  async close(): Promise<void> {}
}

async function flush(rounds = 12): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

test("replays captured ACP session events through the real server bridge", async () => {
  const fixture = await loadFixture();
  const sidecar = new ReplaySidecar(fixture);
  const messages: JsonObject[] = [];
  const server = new AcpServer(config, options, {
    createClient: () => sidecar,
    write: (message) => messages.push(message as JsonObject),
  });

  let nextId = 0;
  const send = async (
    method: string,
    params: JsonObject = {},
  ): Promise<JsonObject> => {
    nextId += 1;
    const id = nextId;
    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    );
    const response = messages.find(
      (message) => message.id === id && message.method === undefined,
    );
    assert.ok(response, `missing response for ${method}`);
    return response;
  };
  const updates = (kind: string): JsonObject[] =>
    messages
      .filter(
        (message) =>
          message.method === "session/update" &&
          (message.params as JsonObject | undefined)?.update &&
          ((message.params as JsonObject).update as JsonObject)
            .sessionUpdate === kind,
      )
      .map(
        (message) =>
          ((message.params as JsonObject).update as JsonObject),
      );

  const initialized = await send("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "orca", version: "replay" },
  });
  const capabilities = (
    (initialized.result as JsonObject).agentCapabilities as JsonObject
  ).sessionCapabilities as JsonObject;
  assert.equal(capabilities.resume !== undefined, true);
  assert.equal(capabilities.delete !== undefined, true);

  const created = await send("session/new", {
    cwd: "/tmp/ling-acp-replay",
    mcpServers: [],
  });
  const sessionId = (created.result as JsonObject).sessionId as string;
  await flush();

  const commands = updates("available_commands_update").at(-1)
    ?.availableCommands as JsonObject[];
  assert.deepEqual(
    commands.map((command) => command.name),
    ["compact", "rename", "context", "plan", "replay-command"],
  );

  const prompt = await send("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "Replay the fixture" }],
  });
  assert.deepEqual(prompt.result, { stopReason: "end_turn" });
  await flush();

  assert.equal(
    updates("session_info_update").at(-1)?.title,
    "Replay Fixture Title",
  );
  assert.equal(
    updates("agent_message_chunk")
      .map((update) => (update.content as JsonObject).text)
      .join(""),
    "Replay answer",
  );
  const toolCalls = updates("tool_call");
  const toolUpdates = updates("tool_call_update");
  assert.equal(
    toolCalls.some(
      (update) =>
        update.toolCallId === "call-replay-1" &&
        update.name === "read_file" &&
        update.status === "in_progress",
    ),
    true,
  );
  assert.equal(
    toolUpdates.some(
      (update) =>
        update.toolCallId === "call-replay-1" &&
        update.status === "completed" &&
        JSON.stringify(update.content).includes("REPLAY_TOOL_OUTPUT"),
    ),
    true,
  );
  assert.deepEqual(updates("usage_update").at(-1), {
    sessionUpdate: "usage_update",
    used: 1200,
    size: 100000,
  });

  const compacted = await send("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "/compact" }],
  });
  assert.deepEqual(compacted.result, { stopReason: "end_turn" });
  await flush();
  assert.equal(
    updates("compaction_update").some(
      (update) =>
        update.status === "completed" &&
        update.compactionId === "cmp-replay" &&
        JSON.stringify(update.summary).includes("Replay summary"),
    ),
    true,
  );

  const deleted = await send("session/delete", { sessionId });
  assert.deepEqual(deleted.result, {});
  assert.deepEqual(
    sidecar.calls.find((call) => call.method === "session.delete")?.params,
    { sessionId },
  );
  await flush();
  assert.equal(
    sidecar.calls.some((call) => call.method === "session.delete"),
    true,
  );
});
