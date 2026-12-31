import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildSidecarEnv,
  findModelSelection,
  loadConfig,
  loadConfigIfExists,
  modelCatalog,
  readConfigRecord,
  requireApiKey,
  resolveModelSelection,
  resolveSidecar,
  writeConfigRecord,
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
    assert.equal(env.LING_MAX_STEPS, "7");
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
