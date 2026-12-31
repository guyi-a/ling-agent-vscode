import fs from "node:fs";
import path from "node:path";

import {
  buildSidecarEnv,
  defaultConfigPath,
  loadConfig,
  loadConfigIfExists,
  normalizeConfig,
  packageRoot,
  packageVersion,
  resolveModelSelection,
  resolveSidecar,
  requireApiKey,
  type ApiProtocol,
  type ApprovalMode,
  type CliOptions,
  type Effort,
  type ModelSelection,
} from "./config.js";
import { SidecarClient } from "./rpc.js";
import { parseArgs, USAGE, type ParsedArgs } from "./args.js";
import type { InitializeResult, SessionSnapshot } from "./types.js";

function parseChoice<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  name: string,
): T | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!allowed.includes(value as T)) {
    throw new Error(
      `Invalid ${name}: ${value}. Use one of: ${allowed.join(", ")}.`,
    );
  }
  return value as T;
}

function readVersion(): string {
  return packageVersion();
}

function makeConfigRedactor(
  config: ReturnType<typeof loadConfig>,
): (text: string) => string {
  const secrets = [
    config.apiKey,
    ...(config.providers ?? []).map((provider) => provider.apiKey),
  ]
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .filter((value) => value.length > 0)
    .sort((left, right) => right.length - left.length);
  return (text) => {
    let result = text;
    for (const secret of secrets) {
      result = result.split(secret).join("<redacted>");
    }
    return result;
  };
}

function selectionFor(
  config: ReturnType<typeof loadConfig>,
  options: CliOptions,
): ModelSelection {
  return resolveModelSelection(normalizeConfig(config), {
    provider: options.provider,
    model: options.model,
    baseUrl: options.baseUrl,
    api: options.api,
    effort: options.effort,
    effortExplicit: true,
  });
}

function buildOptions(
  parsed: ParsedArgs,
  config: ReturnType<typeof loadConfig>,
): CliOptions {
  const mode =
    parseChoice<ApprovalMode>(
      parsed.mode,
      ["manual", "accept-write", "auto", "plan"],
      "mode",
    ) ?? "manual";
  const explicitEffort = parseChoice<Effort>(
    parsed.effort,
    ["low", "medium", "high", "xhigh", "max"],
    "effort",
  );
  const api = parseChoice<ApiProtocol>(
    parsed.api,
    ["openai-completions", "openai-responses", "anthropic-messages"],
    "api protocol",
  );
  const normalized = normalizeConfig(config as Record<string, unknown>);
  const selection = resolveModelSelection(normalized, {
    provider: parsed.provider,
    model: parsed.model,
    baseUrl: parsed.baseUrl,
    api,
    effort: explicitEffort,
    effortExplicit: explicitEffort !== undefined,
  });
  const workspace = path.resolve(parsed.workspace ?? process.cwd());
  if (!fs.existsSync(workspace)) {
    throw new Error(`Workspace does not exist: ${workspace}`);
  }
  if (!fs.statSync(workspace).isDirectory()) {
    throw new Error(`Workspace is not a directory: ${workspace}`);
  }
  return {
    workspace,
    mode,
    provider: parsed.provider,
    model: parsed.model,
    effort: selection.effort,
    api,
    baseUrl: parsed.baseUrl,
    storageRoot: parsed.storageRoot,
    debugLog: parsed.debugLog,
    python: parsed.python,
    prompt: parsed.prompt,
    resume: parsed.resume,
    check: parsed.check,
    noColor: parsed.noColor,
    help: parsed.help,
    version: parsed.version,
  };
}

async function runCheck(
  config: ReturnType<typeof loadConfig>,
  options: CliOptions,
): Promise<void> {
  const selection = selectionFor(config, options);
  requireApiKey(config, selection);
  const launch = resolveSidecar(options);
  const env = buildSidecarEnv(config, options);
  const client = new SidecarClient({
    launch,
    env,
    debugLog: options.debugLog,
    redact: makeConfigRedactor(config),
  });
  try {
    await client.start();
    const initialized = await client.call<InitializeResult>(
      "initialize",
      {
        protocolVersion: 1,
        clientInfo: { name: "ling-cli", version: readVersion() },
      },
      20_000,
    );
    if (initialized.protocolVersion !== 1) {
      throw new Error(
        `Unsupported sidecar protocol: ${initialized.protocolVersion}`,
      );
    }
    const ping = await client.call(
      "ping",
      { nonce: "ling-cli-check" },
      10_000,
    );
    const snapshot = await client.call<SessionSnapshot>(
      "session.snapshot",
      {},
      20_000,
    );
    const summary = {
      ok: true,
      sidecar: {
        kind: launch.kind,
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd,
      },
      config: {
        path: defaultConfigPath(),
        provider: selection.providerId,
        model: selection.modelId,
        api: selection.api,
        baseUrl: selection.baseUrl,
        contextWindowTokens: selection.contextWindowTokens,
      },
      protocolVersion: initialized.protocolVersion,
      serverInfo: initialized.serverInfo,
      capabilities: initialized.capabilities,
      ping,
      snapshot: {
        phase: snapshot.phase,
        sessionId: snapshot.sessionId ?? null,
        entries: snapshot.entries.length,
        pendingApprovals: snapshot.pendingApprovals.length,
        pendingQuestions: snapshot.pendingQuestions.length,
        approvalMode: snapshot.approvalMode ?? null,
        readOnly: snapshot.readOnly ?? false,
      },
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const tail = client.stderrTail();
    throw new Error(tail ? `${message}\nsidecar stderr:\n${tail}` : message);
  } finally {
    await client.close();
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const acp = rawArgs[0] === "acp";
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(acp ? rawArgs.slice(1) : rawArgs);
  } catch (error) {
    process.stderr.write(
      `ling: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
    return;
  }

  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (parsed.version) {
    process.stdout.write(`${readVersion()}\n`);
    return;
  }
  if (parsed.noColor) {
    process.env.NO_COLOR = "1";
  }

  if (acp && parsed.prompt !== undefined) {
    process.stderr.write("ling: --prompt cannot be combined with acp.\n");
    process.exitCode = 2;
    return;
  }

  let config: ReturnType<typeof loadConfig>;
  let options: CliOptions;
  try {
    config = loadConfigIfExists();
    options = buildOptions(parsed, config);
  } catch (error) {
    process.stderr.write(
      `ling: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
    return;
  }

  try {
    if (options.check) {
      await runCheck(config, options);
    } else if (acp) {
      const { runAcp } = await import("./acp/index.js");
      await runAcp(config, options);
    } else {
      const { runTui } = await import("./tui/index.js");
      await runTui(config, options);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const redacted = makeConfigRedactor(config)(message);
    process.stderr.write(`ling: ${redacted}\n`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  process.stderr.write(
    `ling: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
