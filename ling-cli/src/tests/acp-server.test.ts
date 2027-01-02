import assert from "node:assert/strict";
import test from "node:test";

import { AcpServer } from "../acp/index.js";
import type { SidecarLike } from "../acp/bridge.js";
import type { CliOptions, LingConfig } from "../config.js";
import type { JsonObject, SessionSnapshot, UiEvent } from "../types.js";

const config: LingConfig = { apiKey: "test-key", model: "deepseek-flash" };

const options: CliOptions = {
  workspace: "/tmp/ling-acp-server-test",
  mode: "manual",
  effort: "low",
  resume: false,
  check: false,
  noColor: true,
  help: false,
  version: false,
};

function snapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    phase: "idle",
    entries: [],
    pendingApprovals: [],
    pendingQuestions: [],
    queuedMessages: [],
    backgroundTasks: [],
    computerSession: null,
    error: null,
    approvalMode: "manual",
    ...overrides,
  };
}

class FakeSidecar implements SidecarLike {
  readonly calls: Array<{ method: string; params: JsonObject }> = [];
  closed = false;

  constructor(
    private readonly handlers: Record<string, (params: JsonObject) => unknown> = {},
  ) {}

  async start(): Promise<void> {}

  async call<T = unknown>(
    method: string,
    params: JsonObject = {},
  ): Promise<T> {
    this.calls.push({ method, params });
    if (method === "initialize") {
      return { protocolVersion: 1 } as T;
    }
    const handler = this.handlers[method];
    if (handler) {
      return (await handler(params)) as T;
    }
    if (method === "skills.list") {
      return { skills: [] } as T;
    }
    if (method === "session.contextUsage") {
      return { contextWindowTokens: 100_000, usedTokens: 0 } as T;
    }
    return {} as T;
  }

  onEvent(_listener: (event: UiEvent) => void): () => void {
    return () => undefined;
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

function writtenMessages(): {
  messages: JsonObject[];
  write: (message: unknown) => void;
} {
  const messages: JsonObject[] = [];
  return {
    messages,
    write: (message) => {
      messages.push(message as JsonObject);
    },
  };
}

function responseFor(messages: JsonObject[], id: number): JsonObject {
  const found = messages.find(
    (message) => message.id === id && message.method === undefined,
  );
  assert.ok(found, `missing response for ${id}`);
  return found;
}

async function sendRequest(
  server: AcpServer,
  write: (message: unknown) => void,
  messages: JsonObject[],
  id: number,
  method: string,
  params: JsonObject = {},
): Promise<JsonObject> {
  await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  );
  return responseFor(messages, id);
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("ACP initialize advertises list, fork, close, resume and delete", async () => {
  const { messages, write } = writtenMessages();
  const server = new AcpServer(config, options, {
    createClient: () => new FakeSidecar(),
    write,
  });
  const response = await sendRequest(
    server,
    write,
    messages,
    1,
    "initialize",
    { protocolVersion: 1, clientInfo: { name: "orca", version: "test" } },
  );
  const capabilities = response.result as JsonObject;
  const agent = capabilities.agentCapabilities as JsonObject;
  const sessions = agent.sessionCapabilities as JsonObject;
  assert.deepEqual(
    Object.keys(sessions).sort(),
    ["close", "delete", "fork", "list", "resume"],
  );
});

test("ACP session/list maps sidecar sessions and filters by workspace", async () => {
  const sidecars: FakeSidecar[] = [];
  const { messages, write } = writtenMessages();
  const server = new AcpServer(config, options, {
    createClient: () => {
      const sidecar = new FakeSidecar({
        "session.list": (params) => {
          const all = [
            {
              id: "session-a",
              title: "Alpha",
              workspaceRoot: "/tmp/alpha",
              updatedAt: 1_700_000_000_000,
              status: "idle",
            },
            {
              id: "session-b",
              title: "Beta",
              workspaceRoot: "/tmp/beta",
              updatedAt: 1_700_000_001_000,
              status: "idle",
            },
          ];
          const root = params.workspaceRoot;
          return {
            sessions:
              typeof root === "string"
                ? all.filter((session) => session.workspaceRoot === root)
                : all,
          };
        },
      });
      sidecars.push(sidecar);
      return sidecar;
    },
    write,
  });
  await sendRequest(server, write, messages, 1, "initialize", {
    protocolVersion: 1,
    clientInfo: { name: "orca", version: "test" },
  });
  const listed = await sendRequest(server, write, messages, 2, "session/list", {
    cwd: "/tmp/alpha",
  });
  assert.deepEqual(listed.result, {
    sessions: [
      {
        sessionId: "session-a",
        cwd: "/tmp/alpha",
        title: "Alpha",
        updatedAt: new Date(1_700_000_000_000).toISOString(),
      },
    ],
    nextCursor: null,
  });
  assert.equal(sidecars.length, 1);
  assert.equal(sidecars[0]?.closed, true);
  assert.deepEqual(
    sidecars[0]?.calls.find((call) => call.method === "session.list")?.params,
    { workspaceRoot: "/tmp/alpha" },
  );

  const all = await sendRequest(server, write, messages, 3, "session/list", {});
  const allResult = all.result as { sessions: JsonObject[]; nextCursor: null };
  assert.equal(allResult.sessions.length, 2);
  assert.equal(allResult.nextCursor, null);
  const invalidCursor = await sendRequest(
    server,
    write,
    messages,
    4,
    "session/list",
    { cursor: 5 },
  );
  assert.match(
    String((invalidCursor.error as JsonObject).message),
    /cursor must be a string/,
  );
});

test("ACP session/fork creates and opens a new forked session", async () => {
  const sidecars: FakeSidecar[] = [];
  const { messages, write } = writtenMessages();
  const server = new AcpServer(config, options, {
    createClient: () => {
      const sidecar = new FakeSidecar({
        "session.fork": () => ({ sessionId: "session-forked" }),
        "session.open": () => snapshot(),
      });
      sidecars.push(sidecar);
      return sidecar;
    },
    write,
  });
  await sendRequest(server, write, messages, 1, "initialize", {
    protocolVersion: 1,
    clientInfo: { name: "orca", version: "test" },
  });
  const forked = await sendRequest(server, write, messages, 2, "session/fork", {
    sessionId: "session-source",
    cwd: "/tmp/workspace",
    mcpServers: [],
  });
  const result = forked.result as JsonObject;
  assert.equal(result.sessionId, "session-forked");
  assert.ok(Array.isArray(result.configOptions));
  assert.equal(typeof result.models, "object");
  assert.equal(sidecars.length, 2);
  assert.equal(sidecars[0]?.closed, true);
  assert.deepEqual(
    sidecars[0]?.calls.find((call) => call.method === "session.fork")?.params,
    { sessionId: "session-source", workspaceRoot: "/tmp/workspace" },
  );
  assert.deepEqual(
    sidecars[1]?.calls.find((call) => call.method === "session.open")?.params,
    { sessionId: "session-forked", workspaceRoot: "/tmp/workspace" },
  );
  await flush();

  await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "session/set_mode",
      params: { sessionId: "session-forked", modeId: "auto" },
    }),
  );
  assert.equal(
    sidecars[1]?.calls.some((call) => call.method === "session.setMode"),
    true,
  );
});

test("ACP session/fork failures close the one-shot sidecar and return an error", async () => {
  const sidecars: FakeSidecar[] = [];
  const { messages, write } = writtenMessages();
  const server = new AcpServer(config, options, {
    createClient: () => {
      const sidecar = new FakeSidecar({
        "session.fork": () => {
          throw new Error("Unknown session: missing");
        },
      });
      sidecars.push(sidecar);
      return sidecar;
    },
    write,
  });
  await sendRequest(server, write, messages, 1, "initialize", {
    protocolVersion: 1,
    clientInfo: { name: "orca", version: "test" },
  });
  const failed = await sendRequest(server, write, messages, 2, "session/fork", {
    sessionId: "missing",
    cwd: "/tmp/workspace",
  });
  assert.equal(
    (failed.error as JsonObject).message,
    "Unknown session: missing",
  );
  assert.equal(sidecars.length, 1);
  assert.equal(sidecars[0]?.closed, true);
});

test("ACP session/close still routes child ids through the parent bridge", async () => {
  const sidecars: FakeSidecar[] = [];
  const { messages, write } = writtenMessages();
  const server = new AcpServer(config, options, {
    createClient: () => {
      const sidecar = new FakeSidecar({
        "subagent.stop": () => ({
          stopped: true,
          kind: "background",
          task: { id: "child-task-1" },
        }),
      });
      sidecars.push(sidecar);
      return sidecar;
    },
    write,
  });
  await sendRequest(server, write, messages, 1, "initialize", {
    protocolVersion: 1,
    clientInfo: { name: "orca", version: "test" },
  });
  const created = await sendRequest(server, write, messages, 2, "session/new", {
    cwd: "/tmp/workspace",
  });
  const sessionId = (created.result as JsonObject).sessionId;
  await flush();
  const closedChild = await sendRequest(
    server,
    write,
    messages,
    3,
    "session/close",
    { sessionId: "child-task-1" },
  );
  assert.deepEqual(closedChild.result, {});
  assert.deepEqual(
    sidecars[0]?.calls.find((call) => call.method === "subagent.stop")?.params,
    { childId: "child-task-1" },
  );
  assert.equal(sidecars[0]?.closed, false);
  await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "session/set_mode",
      params: { sessionId, modeId: "auto" },
    }),
  );
  assert.equal(
    sidecars[0]?.calls.some((call) => call.method === "session.setMode"),
    true,
  );
});

test("ACP session/resume validates its session id", async () => {
  const { messages, write } = writtenMessages();
  const server = new AcpServer(config, options, {
    createClient: () => new FakeSidecar(),
    write,
  });
  await sendRequest(server, write, messages, 1, "initialize", {
    protocolVersion: 1,
    clientInfo: { name: "orca", version: "test" },
  });
  const missing = await sendRequest(
    server,
    write,
    messages,
    2,
    "session/resume",
    { cwd: "/tmp/workspace" },
  );
  assert.match(
    String((missing.error as JsonObject).message),
    /requires sessionId/,
  );
});

test("ACP session/close releases a parent session idempotently and keeps history resumable", async () => {
  const sidecars: FakeSidecar[] = [];
  const { messages, write } = writtenMessages();
  const server = new AcpServer(config, options, {
    createClient: () => {
      const sidecar = new FakeSidecar({
        "session.open": () => snapshot({ title: "Saved" }),
      });
      sidecars.push(sidecar);
      return sidecar;
    },
    write,
  });
  await sendRequest(server, write, messages, 1, "initialize", {
    protocolVersion: 1,
    clientInfo: { name: "orca", version: "test" },
  });
  const created = await sendRequest(
    server,
    write,
    messages,
    2,
    "session/new",
    { cwd: "/tmp/workspace" },
  );
  const sessionId = (created.result as JsonObject).sessionId;
  assert.equal(typeof sessionId, "string");
  await flush();
  assert.equal(sidecars[0]?.closed, false);

  const closed = await sendRequest(server, write, messages, 3, "session/close", {
    sessionId,
  });
  assert.deepEqual(closed.result, {});
  assert.equal(sidecars[0]?.closed, true);
  assert.equal(
    sidecars[0]?.calls.some((call) => call.method === "session.delete"),
    false,
  );
  const closedAgain = await sendRequest(
    server,
    write,
    messages,
    4,
    "session/close",
    { sessionId },
  );
  assert.deepEqual(closedAgain.result, {});
  const unknown = await sendRequest(
    server,
    write,
    messages,
    5,
    "session/close",
    { sessionId: "missing-session" },
  );
  assert.deepEqual(unknown.result, {});

  const resumed = await sendRequest(
    server,
    write,
    messages,
    6,
    "session/resume",
    { sessionId, cwd: "/tmp/workspace" },
  );
  assert.equal(sidecars.length, 2);
  assert.equal(sidecars[1]?.closed, false);
  assert.equal((resumed.result as JsonObject).sessionId, undefined);
  assert.deepEqual(
    sidecars[1]?.calls.find((call) => call.method === "session.open")?.params,
    { sessionId, workspaceRoot: "/tmp/workspace" },
  );
});
