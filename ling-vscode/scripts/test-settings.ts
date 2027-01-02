import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_SETTINGS,
  acquireConfigLock,
  migrateApiKey,
  migrateSettingsFiles,
  normalizeSettings,
  readSettings,
  validateApiHeaders,
  writeSettings,
  writeSettingsWithMerge,
} from "../src/settings/config";

async function main(): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "ling-settings-"));
  const configPath = join(dir, "nested", "config.json");

  try {
    const missing = await readSettings(configPath);
    assert.deepEqual(missing, DEFAULT_SETTINGS);
    assert.equal(missing.api, "openai-completions");
    assert.equal(missing.effort, "high");
    assert.equal("maxSteps" in missing, false);
    assert.equal(missing.embeddingModel, "text-embedding-v4");
    assert.equal(missing.computerUseEnabled, true);
    assert.equal(missing.computerSessionTtlSeconds, 600);
    assert.equal(missing.computerSessionIdleSeconds, 90);
    assert.equal(missing.computerDeniedApps, "");
    assert.equal(missing.computerAuditEnabled, true);

    const rawPath = join(dir, "raw.json");
    await writeFile(
      rawPath,
      JSON.stringify({
        version: 1,
        apiKey: "",
        model: "deepseek-chat",
        baseUrl: "https://api.deepseek.com/v1",
        api: "grpc",
        effort: "turbo",
        maxSteps: 0,
        maxParallelTools: 99,
        commandTimeoutSeconds: -1,
        approvalTimeoutSeconds: 45,
        contextWindowTokens: 2048,
        keepLastUserTurns: 51,
        computerUseEnabled: "yes",
        computerSessionTtlSeconds: 5,
        computerSessionIdleSeconds: 99999,
        computerDeniedApps: "  slack.exe, discord.exe  ",
        computerAuditEnabled: null,
      }),
      "utf8",
    );
    const normalized = await readSettings(rawPath);
    assert.equal(normalized.api, "openai-completions");
    assert.equal(normalized.effort, "high");
    assert.equal("maxSteps" in normalized, false);
    assert.equal(normalized.maxParallelTools, 4);
    assert.equal(normalized.commandTimeoutSeconds, 3600);
    assert.equal(normalized.approvalTimeoutSeconds, 45);
    assert.equal(normalized.contextWindowTokens, 2048);
    assert.equal(normalized.keepLastUserTurns, 5);
    assert.equal(normalized.embeddingModel, "text-embedding-v4");
    assert.equal(
      normalized.embeddingBaseUrl,
      DEFAULT_SETTINGS.embeddingBaseUrl,
    );
    assert.equal(normalized.embeddingApiKey, "");
    assert.equal(normalized.computerUseEnabled, true);
    assert.equal(normalized.computerSessionTtlSeconds, 600);
    assert.equal(normalized.computerSessionIdleSeconds, 90);
    assert.equal(
      normalized.computerDeniedApps,
      "slack.exe, discord.exe",
    );
    assert.equal(normalized.computerAuditEnabled, true);

    const migrated = migrateApiKey(
      { ...DEFAULT_SETTINGS, apiKey: "" },
      { DEEPSEEK_API_KEY: "sk-deepseek" },
    );
    assert.equal(migrated.migrated, true);
    assert.equal(migrated.source, "DEEPSEEK_API_KEY");
    assert.equal(migrated.settings.apiKey, "sk-deepseek");

    const migratedProvider = migrated.settings.providers[0];
    await writeSettings(
      {
        ...migrated.settings,
        activeProviderId: migratedProvider.id,
        activeModelId: "deepseek-reasoner",
        providers: [
          {
            ...migratedProvider,
            baseUrl: "https://example.test/v1///",
            api: "anthropic-messages",
            apiKey: " sk-deepseek ",
            models: [
              {
                ...migratedProvider.models[0],
                id: " deepseek-reasoner ",
                label: "DeepSeek Reasoner",
              },
            ],
          },
        ],
        effort: "xhigh",
        embeddingModel: " text-embedding-v4 ",
        embeddingBaseUrl:
          "https://dashscope.aliyuncs.com/compatible-mode/v1///",
        embeddingApiKey: " sk-embed ",
        computerUseEnabled: false,
        computerSessionTtlSeconds: 1200,
        computerSessionIdleSeconds: 45,
        computerDeniedApps: " slack.exe, discord.exe ",
        computerAuditEnabled: false,
      },
      configPath,
    );

    const loaded = await readSettings(configPath);
    assert.equal(loaded.model, "deepseek-reasoner");
    assert.equal(loaded.baseUrl, "https://example.test/v1");
    assert.equal(loaded.api, "anthropic-messages");
    assert.equal(loaded.apiKey, "sk-deepseek");
    assert.equal(loaded.effort, "xhigh");
    assert.equal(loaded.embeddingModel, "text-embedding-v4");
    assert.equal(
      loaded.embeddingBaseUrl,
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
    );
    assert.equal(loaded.embeddingApiKey, "sk-embed");
    assert.equal(loaded.computerUseEnabled, false);
    assert.equal(loaded.computerSessionTtlSeconds, 1200);
    assert.equal(loaded.computerSessionIdleSeconds, 45);
    assert.equal(loaded.computerDeniedApps, "slack.exe, discord.exe");
    assert.equal(loaded.computerAuditEnabled, false);

    const raw = JSON.parse(await readFile(configPath, "utf8")) as {
      version: number;
      apiKey?: string;
      activeProviderId: string;
      activeModelId: string;
      providers: Array<{
        id: string;
        apiKey: string;
        models: Array<{ id: string; label?: string }>;
      }>;
    };
    assert.equal(raw.version, 2);
    assert.equal(raw.apiKey, undefined);
    assert.equal(raw.activeProviderId, "deepseek");
    assert.equal(raw.activeModelId, "deepseek-reasoner");
    assert.equal(raw.providers[0].apiKey, "sk-deepseek");
    assert.equal(raw.providers[0].models[0].id, "deepseek-reasoner");
    assert.equal(raw.providers[0].models[0].label, "DeepSeek Reasoner");

    const existing = migrateApiKey(
      normalizeSettings({
        ...DEFAULT_SETTINGS,
        providers: DEFAULT_SETTINGS.providers.map((provider) => ({
          ...provider,
          apiKey: "sk-existing",
        })),
      }),
      { LING_API_KEY: "sk-ling", DEEPSEEK_API_KEY: "sk-deepseek" },
    );
    assert.equal(existing.migrated, false);
    assert.equal(existing.settings.apiKey, "sk-existing");

    const multi = normalizeSettings({
      version: 2,
      activeProviderId: "missing",
      activeModelId: "gpt-6.3-astra",
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          api: "openai-completions",
          baseUrl: "https://api.deepseek.com/v1/",
          apiKey: " sk-deep ",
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
          apiKey: " sk-sub ",
          headers: { "X-Test": " yes " },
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
    });
    assert.equal(multi.activeProviderId, "sub2api");
    assert.equal(multi.activeModelId, "gpt-6.3-astra");
    assert.equal(multi.model, "gpt-6.3-astra");
    assert.equal(multi.api, "openai-responses");
    assert.equal(multi.apiKey, "sk-sub");
    assert.equal(multi.providers[0].baseUrl, "https://api.deepseek.com/v1");
    assert.equal(multi.providers[1].baseUrl, "http://192.168.18.80:14000/v1");
    assert.deepEqual(multi.providers[1].headers, { "X-Test": "yes" });

    const primaryPath = join(dir, "canonical", "config.json");
    const legacyPath = join(dir, "legacy", "config.json");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(dir, "canonical"), { recursive: true });
    await mkdir(join(dir, "legacy"), { recursive: true });
    await writeFile(
      primaryPath,
      JSON.stringify({
        version: 1,
        apiKey: "sk-deepseek",
        model: "deepseek-flash",
        baseUrl: "https://api.deepseek.com/v1",
        api: "openai-completions",
        effort: "high",
      }),
      "utf8",
    );
    await writeFile(
      legacyPath,
      JSON.stringify({
        version: 1,
        apiKey: "sk-sub2api",
        model: "gpt-6.3-astra",
        baseUrl: "http://192.168.18.80:14000/v1",
        api: "openai-responses",
        effort: "medium",
      }),
      "utf8",
    );
    const mergedFiles = await migrateSettingsFiles(primaryPath, [
      legacyPath,
    ]);
    assert.equal(mergedFiles.migrated, true);
    assert.equal(mergedFiles.sources.length, 1);
    assert.equal(mergedFiles.settings.providers.length, 2);
    assert.equal(mergedFiles.settings.activeProviderId, "deepseek");
    assert.equal(
      mergedFiles.settings.providers.some(
        (provider) =>
          provider.api === "openai-responses" &&
          provider.apiKey === "sk-sub2api",
      ),
      true,
    );
    const mergedRaw = JSON.parse(
      await readFile(primaryPath, "utf8"),
    ) as { version: number; providers: unknown[] };
    assert.equal(mergedRaw.version, 2);
    assert.equal(mergedRaw.providers.length, 2);
    const backupFiles = (await import("node:fs/promises")).readdir(
      join(dir, "canonical"),
    );
    assert.equal(
      (await backupFiles).some((name) => name.startsWith("config.json.bak-")),
      true,
    );
    let legacyArchived = false;
    try {
      await readFile(`${legacyPath}.migrated`, "utf8");
      legacyArchived = true;
    } catch {
      legacyArchived = false;
    }
    assert.equal(legacyArchived, true);

    assert.equal(validateApiHeaders({ "X-Trace": "yes" }), null);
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
    assert.match(
      validateApiHeaders(
        Object.fromEntries(
          Array.from({ length: 33 }, (_, index) => [
            `X-${index}`,
            "value",
          ]),
        ),
      ) ?? "",
      /at most 32 entries/,
    );
    assert.match(
      validateApiHeaders({ "X-Large": "x".repeat(4097) }) ?? "",
      /value is too long/,
    );

    const migrationDir = await mkdtemp(
      join(tmpdir(), "ling-settings-migration-lock-"),
    );
    try {
      const primary = join(migrationDir, "primary.json");
      const legacy = join(migrationDir, "legacy.json");
      await writeFile(
        primary,
        JSON.stringify({
          version: 1,
          apiKey: "sk-deepseek",
          model: "deepseek-flash",
          baseUrl: "https://api.deepseek.com/v1",
          api: "openai-completions",
        }),
        "utf8",
      );
      await writeFile(
        legacy,
        JSON.stringify({
          version: 1,
          apiKey: "sk-sub2api",
          model: "gpt-6.3-astra",
          baseUrl: "http://192.168.18.80:14000/v1",
          api: "openai-responses",
        }),
        "utf8",
      );
      const release = await acquireConfigLock(`${primary}.lock`);
      const pending = migrateSettingsFiles(primary, [legacy]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await writeFile(
        primary,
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
              apiKey: "sk-deepseek",
              models: [{ id: "deepseek-flash" }],
            },
            {
              id: "extra",
              name: "Extra",
              api: "openai-completions",
              baseUrl: "https://extra.example/v1",
              apiKey: "sk-extra",
              models: [{ id: "extra-model" }],
            },
          ],
        }),
        "utf8",
      );
      await release();
      const migrated = await pending;
      assert.equal(
        migrated.settings.providers.some(
          (provider) => provider.id === "extra",
        ),
        true,
      );
      assert.equal(
        migrated.settings.providers.some(
          (provider) =>
            provider.api === "openai-responses" &&
            provider.apiKey === "sk-sub2api",
        ),
        true,
      );
    } finally {
      await rm(migrationDir, { recursive: true, force: true });
    }

    const lockDir = await mkdtemp(join(tmpdir(), "ling-settings-lock-"));
    try {
      const lockPath = join(lockDir, "config.json.lock");
      await writeFile(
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
      assert.equal(
        (JSON.parse(await readFile(lockPath, "utf8")) as { token: string })
          .token,
        "live-owner",
      );
      await rm(lockPath);
      const dead = spawnSync(process.execPath, ["-e", ""]);
      assert.ok(dead.pid);
      await writeFile(
        lockPath,
        JSON.stringify({
          pid: dead.pid,
          token: "dead-owner",
          createdAt: Date.now(),
        }),
        "utf8",
      );
      const release = await acquireConfigLock(lockPath, 1_000);
      await writeFile(
        lockPath,
        JSON.stringify({
          pid: process.pid,
          token: "new-owner",
          createdAt: Date.now(),
        }),
        "utf8",
      );
      await release();
      assert.equal(
        (JSON.parse(await readFile(lockPath, "utf8")) as { token: string })
          .token,
        "new-owner",
      );
    } finally {
      await rm(lockDir, { recursive: true, force: true });
    }

    const invalidHeaderPath = join(dir, "invalid-headers.json");
    await writeFile(
      invalidHeaderPath,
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
            apiKey: "sk-test",
            headers: { Authorization: "Bearer override" },
            models: [{ id: "deepseek-flash" }],
          },
        ],
      }),
      "utf8",
    );
    await assert.rejects(
      () => readSettings(invalidHeaderPath),
      /reserved for adapter authentication/,
    );

    const mergeDir = await mkdtemp(join(tmpdir(), "ling-settings-merge-"));
    try {
      const mergePath = join(mergeDir, "config.json");
      const base = normalizeSettings({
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
      });
      await writeSettings(base, mergePath);
      const nextA = normalizeSettings({
        ...base,
        providers: base.providers.map((provider) =>
          provider.id === "deepseek"
            ? { ...provider, baseUrl: "https://api.deepseek.com/v2" }
            : provider,
        ),
      });
      const nextB = normalizeSettings({
        ...base,
        providers: base.providers.map((provider) =>
          provider.id === "sub2api"
            ? { ...provider, name: "Sub2API Updated" }
            : provider,
        ),
      });
      const [savedA, savedB] = await Promise.all([
        writeSettingsWithMerge(nextA, base, mergePath),
        writeSettingsWithMerge(nextB, base, mergePath),
      ]);
      assert.equal(savedA.version, 2);
      assert.equal(savedB.version, 2);
      const saved = await readSettings(mergePath);
      assert.equal(
        saved.providers.find((provider) => provider.id === "deepseek")
          ?.baseUrl,
        "https://api.deepseek.com/v2",
      );
      assert.equal(
        saved.providers.find((provider) => provider.id === "sub2api")
          ?.name,
        "Sub2API Updated",
      );
      const conflict = normalizeSettings({
        ...base,
        providers: base.providers.map((provider) =>
          provider.id === "deepseek"
            ? { ...provider, baseUrl: "https://conflict.example/v1" }
            : provider,
        ),
      });
      await assert.rejects(
        () => writeSettingsWithMerge(conflict, base, mergePath),
        /changed by another Ling window or CLI/,
      );
      const afterConflict = await readSettings(mergePath);
      assert.equal(
        afterConflict.providers.find(
          (provider) => provider.id === "deepseek",
        )?.baseUrl,
        "https://api.deepseek.com/v2",
      );
    } finally {
      await rm(mergeDir, { recursive: true, force: true });
    }

    const precedence = migrateApiKey(
      { ...DEFAULT_SETTINGS, apiKey: "" },
      { LING_API_KEY: "sk-ling", DEEPSEEK_API_KEY: "sk-deepseek" },
    );
    assert.equal(precedence.settings.apiKey, "sk-ling");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  console.log("Ling settings tests passed");
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
