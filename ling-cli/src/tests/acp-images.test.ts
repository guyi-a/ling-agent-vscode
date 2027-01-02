import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { AcpSessionBridge, type SidecarLike } from "../acp/bridge.js";
import {
  ACP_IMAGE_UNSUPPORTED_MESSAGE,
  MAX_ACP_IMAGE_BYTES,
  cleanupAcpImages,
  saveAcpImages,
} from "../acp/attachments.js";
import {
  ACP_PROMPT_CAPABILITIES,
  parsePromptContent,
} from "../acp/protocol.js";
import type { CliOptions, LingConfig } from "../config.js";
import type { JsonObject, SessionSnapshot, UiEvent } from "../types.js";

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03,
]);
const PNG_BASE64 = PNG_BYTES.toString("base64");

const options: CliOptions = {
  workspace: "/tmp/ling-acp-image-test",
  mode: "manual",
  effort: "low",
  resume: false,
  check: false,
  noColor: true,
  help: false,
  version: false,
};

const visionConfig: LingConfig = {
  version: 2,
  activeProviderId: "text",
  activeModelId: "text-model",
  providers: [
    {
      id: "text",
      name: "Text",
      api: "openai-completions",
      baseUrl: "https://text.test/v1",
      apiKey: "sk-text",
      models: [
        {
          id: "text-model",
          label: "Text Model",
          supportsVision: false,
        },
      ],
    },
    {
      id: "vision",
      name: "Vision",
      api: "openai-responses",
      baseUrl: "https://vision.test/v1",
      apiKey: "sk-vision",
      models: [
        {
          id: "vision-model",
          label: "Vision Model",
          supportsVision: true,
        },
      ],
    },
  ],
};

class FakeSidecar implements SidecarLike {
  readonly calls: Array<{ method: string; params: JsonObject }> = [];
  failStart = false;
  private readonly listeners: Array<(event: UiEvent) => void> = [];

  async start(): Promise<void> {}

  async call<T = unknown>(
    method: string,
    params: JsonObject = {},
  ): Promise<T> {
    this.calls.push({ method, params });
    if (method === "initialize") {
      return { protocolVersion: 1 } as T;
    }
    if (method === "session.start" && this.failStart) {
      throw new Error("sidecar unavailable");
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

  async close(): Promise<void> {}

  emit(event: UiEvent): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
  }

  snapshot(phase: string, error: string | null = null): void {
    const snapshot: SessionSnapshot = {
      phase,
      entries: [],
      pendingApprovals: [],
      pendingQuestions: [],
      queuedMessages: [],
      backgroundTasks: [],
      computerSession: null,
      error,
    };
    this.emit({ type: "session.snapshot", snapshot });
  }
}

async function setup(
  cwd: string,
  config: LingConfig = visionConfig,
): Promise<{ fake: FakeSidecar; bridge: AcpSessionBridge }> {
  const fake = new FakeSidecar();
  const bridge = new AcpSessionBridge({
    surface: "orca",
    sessionId: "session-1",
    cwd,
    config,
    options,
    notify: () => undefined,
    requestPermission: async () => null,
    supportsFormElicitation: () => false,
    requestElicitation: async () => null,
    log: () => undefined,
    createClient: () => fake,
  });
  await bridge.start();
  return { fake, bridge };
}

test("ACP declares image prompt capability", () => {
  assert.equal(ACP_PROMPT_CAPABILITIES.image, true);
  assert.equal(ACP_PROMPT_CAPABILITIES.audio, false);
  assert.equal(ACP_PROMPT_CAPABILITIES.embeddedContext, false);
});

test("parsePromptContent preserves text, images, resources and notices", () => {
  const parsed = parsePromptContent([
    { type: "text", text: "Look at this." },
    { type: "image", data: PNG_BASE64, mimeType: "image/png" },
    {
      type: "resource_link",
      uri: "file:///tmp/example/notes.txt",
      name: "notes.txt",
      description: "Project notes",
    },
    {
      type: "resource",
      resource: {
        uri: "file:///tmp/example/inline.txt",
        mimeType: "text/plain",
        text: "inline text",
      },
    },
    {
      type: "resource",
      resource: {
        uri: "file:///tmp/example/embedded.png",
        mimeType: "image/png",
        blob: PNG_BASE64,
      },
    },
    { type: "audio", data: "AAAA", mimeType: "audio/wav" },
    { type: "video", data: "secret-payload" },
  ]);
  assert.equal(parsed.images.length, 2);
  assert.deepEqual(parsed.images[0], {
    data: PNG_BASE64,
    mimeType: "image/png",
  });
  assert.match(parsed.text, /Look at this\./);
  assert.match(parsed.text, /Referenced resource: .*notes\.txt/);
  assert.match(parsed.text, /inline text/);
  assert.match(parsed.text, /Audio content is not supported/);
  assert.match(parsed.text, /Unsupported content block omitted: video/);
  assert.doesNotMatch(parsed.text, /secret-payload/);
});

test("saveAcpImages validates and writes content-addressed image files", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "ling-acp-images-"));
  try {
    const saved = await saveAcpImages(cwd, [
      { data: PNG_BASE64, mimeType: "image/png" },
    ]);
    assert.equal(saved.attachments.length, 1);
    const attachment = saved.attachments[0]!;
    assert.equal(attachment.kind, "image");
    assert.equal(attachment.mediaType, "image/png");
    assert.match(
      attachment.relativePath,
      /^\.agents\/attachments\/orca-[0-9a-f]{16}\.png$/,
    );
    assert.equal(attachment.name, path.basename(attachment.relativePath));
    assert.deepEqual(saved.createdPaths, [attachment.relativePath]);
    const absolute = path.join(cwd, ...attachment.relativePath.split("/"));
    assert.deepEqual(await readFile(absolute), PNG_BYTES);
    if (process.platform !== "win32") {
      assert.equal((await stat(absolute)).mode & 0o777, 0o600);
    }

    const repeated = await saveAcpImages(cwd, [
      { data: PNG_BASE64, mimeType: "image/png" },
    ]);
    assert.deepEqual(repeated.createdPaths, []);
    assert.equal(repeated.attachments[0]?.relativePath, attachment.relativePath);

    await cleanupAcpImages(cwd, saved.createdPaths);
    await assert.rejects(() => stat(absolute));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("saveAcpImages rejects invalid images before writing anything", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "ling-acp-images-invalid-"));
  try {
    await assert.rejects(
      () =>
        saveAcpImages(cwd, [
          { data: PNG_BASE64, mimeType: "image/png" },
          { data: PNG_BASE64, mimeType: "image/svg+xml" },
        ]),
      /Unsupported image type/,
    );
    await assert.rejects(
      () =>
        saveAcpImages(cwd, [
          { data: "not base64!", mimeType: "image/png" },
        ]),
      /not valid base64/,
    );
    await assert.rejects(
      () => saveAcpImages(cwd, [{ data: "", mimeType: "image/png" }]),
      /not valid base64/,
    );
    const oversized = Buffer.alloc(MAX_ACP_IMAGE_BYTES + 1).toString("base64");
    await assert.rejects(
      () =>
        saveAcpImages(cwd, [
          { data: oversized, mimeType: "image/png" },
        ]),
      /MB limit/,
    );
    await assert.rejects(
      () =>
        saveAcpImages(
          cwd,
          Array.from({ length: 5 }, () => ({
            data: PNG_BASE64,
            mimeType: "image/png",
          })),
        ),
      /At most 4 image attachments/,
    );
    await assert.rejects(() => readdir(path.join(cwd, ".agents", "attachments")));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("bridge prompt sends saved image attachments and supports image-only prompts", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "ling-acp-bridge-images-"));
  try {
    const { fake, bridge } = await setup(cwd, {
      ...visionConfig,
      activeProviderId: "vision",
      activeModelId: "vision-model",
    });
    const pending = bridge.prompt("describe this", [
      { data: PNG_BASE64, mimeType: "image/png" },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    fake.snapshot("running");
    fake.snapshot("idle");
    assert.equal(await pending, "end_turn");
    const start = fake.calls.find((call) => call.method === "session.start");
    assert.equal(start?.params.prompt, "describe this");
    const attachments = start?.params.attachments as Array<
      Record<string, unknown>
    >;
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0]?.kind, "image");
    assert.equal(attachments[0]?.mediaType, "image/png");
    assert.match(
      String(attachments[0]?.relativePath),
      /^\.agents\/attachments\/orca-[0-9a-f]{16}\.png$/,
    );
    assert.equal(start?.params.attachments instanceof Array, true);
    const startCall = fake.calls.find((call) => call.method === "session.start");
    assert.equal(startCall?.params.prompt, "describe this");

    const imageOnly = bridge.prompt("", [
      { data: PNG_BASE64, mimeType: "image/png" },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    fake.snapshot("running");
    fake.snapshot("idle");
    assert.equal(await imageOnly, "end_turn");
    const startCalls = fake.calls.filter(
      (call) => call.method === "session.start",
    );
    assert.equal(startCalls.length, 2);
    assert.equal(startCalls[1]?.params.prompt, "");
    assert.equal(
      (startCalls[1]?.params.attachments as unknown[]).length,
      1,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("bridge cleans up newly saved images when session.start fails", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "ling-acp-bridge-cleanup-"));
  try {
    const { fake, bridge } = await setup(cwd, {
      ...visionConfig,
      activeProviderId: "vision",
      activeModelId: "vision-model",
    });
    fake.failStart = true;
    await assert.rejects(
      () =>
        bridge.prompt("describe", [
          { data: PNG_BASE64, mimeType: "image/png" },
        ]),
      /sidecar unavailable/,
    );
    await assert.rejects(() => readdir(path.join(cwd, ".agents", "attachments")));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("bridge gates images by the current model supportsVision setting", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "ling-acp-bridge-vision-"));
  try {
    const { fake, bridge } = await setup(cwd);
    await assert.rejects(
      () =>
        bridge.prompt("describe", [
          { data: PNG_BASE64, mimeType: "image/png" },
        ]),
      new RegExp(ACP_IMAGE_UNSUPPORTED_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    assert.equal(
      fake.calls.some((call) => call.method === "session.start"),
      false,
    );
    await assert.rejects(() => readdir(path.join(cwd, ".agents", "attachments")));

    await bridge.setModel("vision/vision-model");
    const switchCall = fake.calls.find(
      (call) => call.method === "session.setModel",
    );
    assert.equal(switchCall?.params.supportsVision, true);

    const pending = bridge.prompt("describe", [
      { data: PNG_BASE64, mimeType: "image/png" },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    fake.snapshot("running");
    fake.snapshot("idle");
    assert.equal(await pending, "end_turn");

    await bridge.setModel("text/text-model");
    const lastSwitch = fake.calls
      .filter((call) => call.method === "session.setModel")
      .at(-1);
    assert.equal(lastSwitch?.params.supportsVision, false);
    await assert.rejects(
      () =>
        bridge.prompt("describe", [
          { data: PNG_BASE64, mimeType: "image/png" },
        ]),
      /does not support image/,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("failed snapshots surface the error message before refusal", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "ling-acp-bridge-failed-"));
  const updates: JsonObject[] = [];
  try {
    const fake = new FakeSidecar();
    const bridge = new AcpSessionBridge({
      surface: "orca",
      sessionId: "session-1",
      cwd,
      config: {
        ...visionConfig,
        activeProviderId: "vision",
        activeModelId: "vision-model",
      },
      options,
      notify: (_method, params) => {
        updates.push((params as JsonObject).update as JsonObject);
      },
      requestPermission: async () => null,
      supportsFormElicitation: () => false,
      requestElicitation: async () => null,
      log: () => undefined,
      createClient: () => fake,
    });
    await bridge.start();
    const pending = bridge.prompt("hi");
    await new Promise((resolve) => setImmediate(resolve));
    fake.snapshot("failed", "The selected model does not support image input.");
    assert.equal(await pending, "refusal");
    assert.equal(
      updates.some(
        (update) =>
          update.sessionUpdate === "agent_message_chunk" &&
          (update.content as JsonObject | undefined)?.text ===
            "The selected model does not support image input.",
      ),
      true,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
