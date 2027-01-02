import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import {
  acquireConfigLock,
  buildSidecarEnv,
  findModelSelection,
  loadConfig,
  loadConfigIfExists,
  modelCatalog,
  readConfigRecord,
  requireApiKey,
  resolveModelSelection,
  resolveSidecar,
  validateApiHeaders,
  writeConfigRecord,
  writeMergedConfigRecord,
  type CliOptions,
} from "../config.js";
import {
  buildConfigRecord,
  configValues,
} from "../settings.js";

function options(overrides: Partial<CliOptions> = {}): CliOptions {
  return {
    workspace: path.resolve("."),
    mode: "manual",
    effort: "low",
    resume: false,
    check: false,
    noColor: false,
    help: false,
    version: false,
    ...overrides,
  };
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ling-cli-test-"));
}

test("loads config and validates the API key", () => {
  const root = tempDir();
  const configPath = path.join(root, "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      version: 1,
      apiKey: "  test-key  ",
      model: "cfg-model",
      baseUrl: "https://example.test/v1",
      api: "openai-completions",
    }),
    "utf8",
  );
  try {
    const config = loadConfig(configPath);
    assert.equal(config.model, "cfg-model");
    assert.equal(requireApiKey(config), "test-key");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects missing, invalid, and keyless configs", () => {
  const root = tempDir();
  try {
    assert.throws(
      () => loadConfig(path.join(root, "missing.json")),
      /not found/,
    );
    const invalid = path.join(root, "invalid.json");
    fs.writeFileSync(invalid, "{not json", "utf8");
    assert.throws(() => loadConfig(invalid), /not valid JSON/);
    const keyless = path.join(root, "keyless.json");
    fs.writeFileSync(keyless, JSON.stringify({ model: "m" }), "utf8");
    assert.throws(() => requireApiKey(loadConfig(keyless)), /no API key/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("allows starting the TUI without a config or API key", () => {
  const root = tempDir();
  try {
    const missing = path.join(root, "missing.json");
    assert.deepEqual(loadConfigIfExists(missing), {});
    const env = buildSidecarEnv({}, options());
    assert.equal(env.LING_API_KEY, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the launch surface overrides any inherited client identity", () => {
  const previous = process.env.LING_SURFACE;
  try {
    process.env.LING_SURFACE = "orca";
    assert.equal(buildSidecarEnv({}, options()).LING_SURFACE, "tui");
    assert.equal(buildSidecarEnv({}, options(), "acp").LING_SURFACE, "acp");
    assert.equal(buildSidecarEnv({}, options(), "orca").LING_SURFACE, "orca");
  } finally {
    if (previous === undefined) delete process.env.LING_SURFACE;
    else process.env.LING_SURFACE = previous;
  }
});

test("derives Orca visual skill root and chat scratch only for Orca", () => {
  const root = tempDir();
  const resources = path.join(
    root,
    "Orca.app",
    "Contents",
    "Resources",
  );
  const skillsRoot = path.join(
    resources,
    "native-chat-visuals",
    "skills",
  );
  const skillDir = path.join(skillsRoot, "orca-chat-visuals");
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, "SKILL.md"),
    "---\nname: orca-chat-visuals\ndescription: Visuals\n---\n",
    "utf8",
  );
  const cli = path.join(resources, "bin", "orca");
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, "stub", "utf8");
  const userData = path.join(root, "user-data");
  const sessionId = "0f3b5e76-9a0d-4a86-8d42-7b1f9c2e4a10";
  const digest = createHash("sha256")
    .update(sessionId, "utf8")
    .digest("hex")
    .slice(0, 32);
  const expectedScratch = path.join(
    userData,
    "chat-scratch",
    digest,
  );
  const names = [
    "ORCA_CLI_COMMAND",
    "ORCA_USER_DATA_PATH",
    "ORCA_AGENT_SESSION_ID",
    "ORCA_CHAT_SCRATCH_DIR",
    "LING_ORCA_SKILLS_ROOT",
  ] as const;
  const saved: Partial<Record<(typeof names)[number], string>> = {};
  for (const name of names) {
    if (process.env[name] !== undefined) {
      saved[name] = process.env[name];
    }
  }
  process.env.ORCA_CLI_COMMAND = cli;
  process.env.ORCA_USER_DATA_PATH = userData;
  process.env.ORCA_AGENT_SESSION_ID = sessionId;
  process.env.ORCA_CHAT_SCRATCH_DIR = path.join(root, "stale-scratch");
  delete process.env.LING_ORCA_SKILLS_ROOT;
  try {
    const orca = buildSidecarEnv({}, options(), "orca");
    assert.equal(orca.LING_SURFACE, "orca");
    assert.equal(orca.LING_ORCA_SKILLS_ROOT, skillsRoot);
    assert.equal(orca.ORCA_CHAT_SCRATCH_DIR, expectedScratch);
    assert.equal(fs.statSync(expectedScratch).isDirectory(), true);

    for (const surface of ["tui", "acp"] as const) {
      const env = buildSidecarEnv({}, options(), surface);
      assert.equal(env.LING_ORCA_SKILLS_ROOT, undefined);
      assert.equal(env.ORCA_CHAT_SCRATCH_DIR, undefined);
    }
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[name];
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("reads and writes a config record", async () => {
  const root = tempDir();
  const configPath = path.join(root, "Ling", "config.json");
  try {
    await writeConfigRecord(
      { version: 1, model: "cfg-model", apiKey: "secret" },
      configPath,
    );
    assert.deepEqual(await readConfigRecord(configPath), {
      version: 1,
      model: "cfg-model",
      apiKey: "secret",
    });
    assert.deepEqual(
      await readConfigRecord(path.join(root, "none.json")),
      {},
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("clears shell overrides and does not mutate process.env", () => {
  const saved = {
    LING_MODEL: process.env.LING_MODEL,
    LING_API_KEY: process.env.LING_API_KEY,
    LING_STORAGE_ROOT: process.env.LING_STORAGE_ROOT,
  };
  process.env.LING_MODEL = "leaked-model";
  process.env.LING_API_KEY = "leaked-key";
  process.env.LING_STORAGE_ROOT = "C:\\leaked";
  try {
    const env = buildSidecarEnv(
      {
        apiKey: "real-key",
        model: "cfg-model",
        baseUrl: "https://example.test/v1",
        api: "openai-completions",
        maxSteps: 7,
        contextWindowTokens: 200000,
      },
      options({ model: "cli-model" }),
    );
    assert.equal(env.LING_API_KEY, "real-key");
    assert.equal(env.LING_MODEL, "cli-model");
    assert.equal(env.LING_MAX_STEPS, undefined);
    assert.equal(env.LING_CONTEXT_WINDOW_TOKENS, "200000");
    assert.equal(env.LING_STORAGE_ROOT, undefined);
    assert.equal(env.PYTHONUTF8, "1");
    assert.equal(process.env.LING_MODEL, "leaked-model");
    assert.equal(process.env.LING_API_KEY, "leaked-key");
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
});

test("sets an explicit storage root and resolves an explicit sidecar", () => {
  const root = tempDir();
  const saved = process.env.LING_SIDECAR_PATH;
  const exe = path.join(root, "ling-sidecar.exe");
  fs.writeFileSync(exe, "stub", "utf8");
  process.env.LING_SIDECAR_PATH = exe;
  try {
    const env = buildSidecarEnv(
      { apiKey: "key" },
      options({ storageRoot: path.join(root, "state") }),
    );
    assert.equal(
      env.LING_STORAGE_ROOT,
      path.resolve(root, "state"),
    );
    const launch = resolveSidecar(options());
    assert.equal(launch.kind, "exe");
    assert.equal(launch.command, exe);
    assert.equal(launch.cwd, root);
  } finally {
    if (saved === undefined) {
      delete process.env.LING_SIDECAR_PATH;
    } else {
      process.env.LING_SIDECAR_PATH = saved;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects reserved or malformed headers when loading config", () => {
  const root = tempDir();
  const configPath = path.join(root, "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      version: 2,
      activeProviderId: "deepseek",
      activeModelId: "deepseek-flash",
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          api: "openai-completions",
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "test-key",
          headers: { Authorization: "Bearer override" },
          models: [{ id: "deepseek-flash" }],
        },
      ],
    }),
    "utf8",
  );
  try {
    assert.throws(
      () => loadConfig(configPath),
      /reserved for adapter authentication/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("normalizes v2 providers and resolves active model env", () => {
  const root = tempDir();
  const configPath = path.join(root, "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      version: 2,
      activeProviderId: "deepseek",
      activeModelId: "deepseek-flash",
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          api: "openai-completions",
          baseUrl: "https://api.deepseek.com/v1/",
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
          baseUrl: "http://192.168.18.80:14000/v1/",
          apiKey: "sk-sub2api",
          headers: { "X-Test": "yes" },
          models: [
            {
              id: "gpt-6.3-astra",
              label: "GPT-6.3 Astra",
              contextWindowTokens: 1050000,
              defaultEffort: "medium",
              supportsVision: true,
            },
          ],
        },
      ],
      effort: "low",
      contextWindowTokens: 900000,
    }),
    "utf8",
  );
  try {
    const config = loadConfig(configPath);
    assert.equal(config.activeProviderId, "deepseek");
    assert.equal(config.providers?.length, 2);
    assert.equal(
      config.providers?.[0].baseUrl,
      "https://api.deepseek.com/v1",
    );
    assert.equal(
      config.providers?.[1].baseUrl,
      "http://192.168.18.80:14000/v1",
    );

    const active = buildSidecarEnv(
      config,
      options({ effort: "high" }),
    );
    assert.equal(active.LING_PROVIDER, "deepseek");
    assert.equal(active.LING_MODEL, "deepseek-flash");
    assert.equal(active.LING_API_KEY, "sk-deepseek");
    assert.equal(active.LING_API_PROTOCOL, "openai-completions");
    assert.equal(active.LING_API_BASE_URL, "https://api.deepseek.com/v1");
    assert.equal(active.LING_CONTEXT_WINDOW_TOKENS, "1000000");
    assert.equal(active.LING_API_HEADERS, undefined);

    const switched = buildSidecarEnv(
      config,
      options({
        provider: "sub2api",
        effort: "medium",
      }),
    );
    assert.equal(switched.LING_PROVIDER, "sub2api");
    assert.equal(switched.LING_MODEL, "gpt-6.3-astra");
    assert.equal(switched.LING_API_KEY, "sk-sub2api");
    assert.equal(switched.LING_API_PROTOCOL, "openai-responses");
    assert.equal(
      switched.LING_API_BASE_URL,
      "http://192.168.18.80:14000/v1",
    );
    assert.equal(switched.LING_CONTEXT_WINDOW_TOKENS, "1050000");
    assert.equal(switched.LING_API_HEADERS, '{"X-Test":"yes"}');

    const composite = resolveModelSelection(config, {
      model: "sub2api/gpt-6.3-astra",
      effortExplicit: false,
    });
    assert.equal(composite.providerId, "sub2api");
    assert.equal(composite.modelId, "gpt-6.3-astra");
    assert.equal(composite.compositeId, "sub2api/gpt-6.3-astra");
    assert.equal(composite.effort, "medium");
    assert.equal(composite.contextWindowTokens, 1050000);
    assert.equal(composite.supportsVision, true);
    assert.equal(switched.LING_SUPPORTS_VISION, "1");
    assert.equal(active.LING_SUPPORTS_VISION, undefined);

    const catalog = modelCatalog(config);
    assert.deepEqual(
      catalog.map((entry) => entry.compositeId),
      ["deepseek/deepseek-flash", "sub2api/gpt-6.3-astra"],
    );
    assert.equal(
      findModelSelection(config, "sub2api/gpt-6.3-astra")?.apiKey,
      "sk-sub2api",
    );
    assert.throws(
      () => resolveModelSelection(config, { provider: "missing" }),
      /Unknown provider/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("TUI config editor updates the active provider and keeps other providers", () => {
  const original = {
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
        models: [{ id: "deepseek-flash", label: "DeepSeek Flash" }],
      },
      {
        id: "sub2api",
        name: "Sub2API",
        api: "openai-responses",
        baseUrl: "http://192.168.18.80:14000/v1",
        apiKey: "sk-sub2api",
        models: [{ id: "gpt-6.3-astra" }],
      },
    ],
    effort: "high",
    contextWindowTokens: 1000000,
  };
  const values = configValues(original);
  assert.equal(values.apiKey, "sk-deepseek");
  assert.equal(values.model, "deepseek-flash");
  const next = buildConfigRecord(original, {
    ...values,
    model: "deepseek-chat",
    api: "openai-responses",
    apiKey: "sk-updated",
  });
  assert.equal(next.version, 2);
  assert.equal(next.activeModelId, "deepseek-chat");
  const providers = next.providers as Array<{
    id: string;
    api: string;
    apiKey: string;
    models: Array<{ id: string }>;
  }>;
  assert.equal(providers.length, 2);
  assert.equal(providers[0].api, "openai-responses");
  assert.equal(providers[0].apiKey, "sk-updated");
  assert.equal(
    providers[0].models.some((model) => model.id === "deepseek-chat"),
    true,
  );
  assert.equal(providers[1].apiKey, "sk-sub2api");
  assert.equal(providers[1].api, "openai-responses");
});

test("validates provider headers with reserved auth fields and limits", () => {
  assert.equal(validateApiHeaders({ "X-Trace": " yes " }), null);
  assert.match(
    validateApiHeaders({ Authorization: "Bearer override" }) ?? "",
    /reserved for adapter authentication/,
  );
  assert.match(
    validateApiHeaders({ "x-api-key": "override" }) ?? "",
    /reserved for adapter authentication/,
  );
  assert.match(
    validateApiHeaders({ "Bad Header": "value" }) ?? "",
    /invalid header name/,
  );
  assert.match(
    validateApiHeaders({ "X-Bad": "line1\nline2" }) ?? "",
    /invalid header value/,
  );
  const tooMany = Object.fromEntries(
    Array.from({ length: 33 }, (_, index) => [`X-${index}`, "value"]),
  );
  assert.match(
    validateApiHeaders(tooMany) ?? "",
    /at most 32 entries/,
  );
  assert.match(
    validateApiHeaders({ "X-Large": "x".repeat(4097) }) ?? "",
    /value is too long/,
  );
});

test("merges concurrent provider edits and rejects same-provider conflicts", async () => {
  const root = tempDir();
  const configPath = path.join(root, "config.json");
  const base = {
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
        models: [{ id: "deepseek-flash" }],
      },
      {
        id: "sub2api",
        name: "Sub2API",
        api: "openai-responses",
        baseUrl: "http://192.168.18.80:14000/v1",
        apiKey: "sk-sub2api",
        models: [{ id: "gpt-6.3-astra" }],
      },
    ],
    effort: "high",
  };
  try {
    await writeConfigRecord(base, configPath);
    const nextA = structuredClone(base);
    nextA.providers[0]!.baseUrl = "https://api.deepseek.com/v2";
    const nextB = structuredClone(base);
    nextB.providers[1]!.name = "Sub2API Updated";

    const baseFile = path.join(root, "base.json");
    const nextAFile = path.join(root, "next-a.json");
    const nextBFile = path.join(root, "next-b.json");
    fs.writeFileSync(baseFile, JSON.stringify(base), "utf8");
    fs.writeFileSync(nextAFile, JSON.stringify(nextA), "utf8");
    fs.writeFileSync(nextBFile, JSON.stringify(nextB), "utf8");
    const moduleUrl = new URL("../config.js", import.meta.url).href;
    const script = `
      import fs from "node:fs";
      import { writeMergedConfigRecord } from ${JSON.stringify(moduleUrl)};
      const [baseFile, nextFile, configPath] = process.argv.slice(1);
      const base = JSON.parse(fs.readFileSync(baseFile, "utf8"));
      const next = JSON.parse(fs.readFileSync(nextFile, "utf8"));
      await writeMergedConfigRecord(base, next, configPath);
    `;
    const runWriter = promisify(execFile);
    await Promise.all([
      runWriter(process.execPath, [
        "--input-type=module",
        "-e",
        script,
        baseFile,
        nextAFile,
        configPath,
      ]),
      runWriter(process.execPath, [
        "--input-type=module",
        "-e",
        script,
        baseFile,
        nextBFile,
        configPath,
      ]),
    ]);
    const saved = (await readConfigRecord(configPath)) as {
      providers: Array<{ id: string; name: string; baseUrl: string }>;
    };
    const deepseek = saved.providers.find((p) => p.id === "deepseek");
    const sub2api = saved.providers.find((p) => p.id === "sub2api");
    assert.equal(deepseek?.baseUrl, "https://api.deepseek.com/v2");
    assert.equal(sub2api?.name, "Sub2API Updated");

    const conflict = structuredClone(base);
    conflict.providers[0]!.baseUrl = "https://conflict.example/v1";
    await assert.rejects(
      () => writeMergedConfigRecord(base, conflict, configPath),
      /changed by another Ling window or CLI/,
    );
    const afterConflict = (await readConfigRecord(configPath)) as {
      providers: Array<{ id: string; baseUrl: string }>;
    };
    assert.equal(
      afterConflict.providers.find((p) => p.id === "deepseek")?.baseUrl,
      "https://api.deepseek.com/v2",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("config lock keeps live owners and token-checked release", async () => {
  const root = tempDir();
  const lockPath = path.join(root, "config.json.lock");
  try {
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        token: "live-owner",
        createdAt: Date.now() - 120_000,
      }),
      "utf8",
    );
    await assert.rejects(
      () => acquireConfigLock(lockPath, 150),
      /Timed out waiting for the Ling config lock/,
    );
    assert.equal(fs.existsSync(lockPath), true);

    fs.unlinkSync(lockPath);
    const dead = spawnSync(process.execPath, ["-e", ""]);
    assert.ok(dead.pid);
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: dead.pid,
        token: "dead-owner",
        createdAt: Date.now(),
      }),
      "utf8",
    );
    const release = await acquireConfigLock(lockPath, 1_000);
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        token: "new-owner",
        createdAt: Date.now(),
      }),
      "utf8",
    );
    await release();
    const current = JSON.parse(
      fs.readFileSync(lockPath, "utf8"),
    ) as { token: string };
    assert.equal(current.token, "new-owner");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("provider merge keeps concurrent edits while global fields use last writer", async () => {
  const root = tempDir();
  const configPath = path.join(root, "config.json");
  const base = {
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
        models: [{ id: "deepseek-flash" }],
      },
      {
        id: "sub2api",
        name: "Sub2API",
        api: "openai-responses",
        baseUrl: "http://192.168.18.80:14000/v1",
        apiKey: "sk-sub2api",
        models: [{ id: "gpt-6.3-astra" }],
      },
    ],
    effort: "high",
  };
  try {
    const concurrent = structuredClone(base);
    concurrent.providers[0]!.name = "DeepSeek Concurrent";
    concurrent.effort = "high";
    await writeConfigRecord(concurrent, configPath);
    const next = structuredClone(base);
    next.effort = "low";
    const merged = await writeMergedConfigRecord(base, next, configPath);
    assert.equal(merged.effort, "low");
    const saved = (await readConfigRecord(configPath)) as {
      effort: string;
      providers: Array<{ id: string; name: string }>;
    };
    assert.equal(saved.effort, "low");
    assert.equal(
      saved.providers.find((provider) => provider.id === "deepseek")?.name,
      "DeepSeek Concurrent",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
