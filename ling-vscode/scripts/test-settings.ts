import assert from "node:assert/strict";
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
  migrateApiKey,
  migrateSettingsFiles,
  normalizeSettings,
  readSettings,
  writeSettings,
} from "../src/settings/config";

async function main(): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "ling-settings-"));
  const configPath = join(dir, "nested", "config.json");

  try {
    const missing = await readSettings(configPath);
    assert.deepEqual(missing, DEFAULT_SETTINGS);
    assert.equal(missing.api, "openai-completions");
    assert.equal(missing.effort, "high");
    assert.equal(missing.maxSteps, 50);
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
    assert.equal(normalized.maxSteps, 50);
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
    let legacyArchived = false;
    try {
      await readFile(`${legacyPath}.migrated`, "utf8");
      legacyArchived = true;
    } catch {
      legacyArchived = false;
    }
    assert.equal(legacyArchived, true);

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
