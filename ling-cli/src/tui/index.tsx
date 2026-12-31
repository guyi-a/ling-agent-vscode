import React from "react";
import { render } from "ink";

import {
  buildSidecarEnv,
  packageVersion,
  requireApiKey,
  resolveModelSelection,
  resolveSidecar,
  type CliOptions,
  type LingConfig,
} from "../config.js";
import { SidecarClient } from "../rpc.js";
import type { InitializeResult, SessionSnapshot } from "../types.js";
import { App } from "./App.js";

function makeRedactor(secrets: string[]): (text: string) => string {
  const values = secrets
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .sort((left, right) => right.length - left.length);
  if (values.length === 0) {
    return (text) => text;
  }
  return (text) => {
    let result = text;
    for (const secret of values) {
      result = result.split(secret).join("<redacted>");
    }
    return result;
  };
}

export async function runTui(
  config: LingConfig,
  options: CliOptions,
): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      "The interactive TUI requires a TTY. Use `ling --check` for " +
        "non-interactive verification.",
    );
  }

  const selection = resolveModelSelection(config, {
    provider: options.provider,
    model: options.model,
    baseUrl: options.baseUrl,
    api: options.api,
    effort: options.effort,
    effortExplicit: true,
  });
  const apiKey = selection.apiKey.trim();
  const initialPrompt = options.prompt?.trim() || undefined;
  if (initialPrompt) {
    requireApiKey(config, selection);
  }
  const launch = resolveSidecar(options);
  const env = buildSidecarEnv(config, options);
  const client = new SidecarClient({
    launch,
    env,
    debugLog: options.debugLog,
    redact: makeRedactor([
      selection.apiKey,
      ...(config.providers ?? []).map((provider) => provider.apiKey),
    ]),
  });

  await client.start();
  try {
    const initialized = await client.call<InitializeResult>(
      "initialize",
      {
        protocolVersion: 1,
        clientInfo: {
          name: "ling-cli",
          version: packageVersion(),
        },
      },
      20_000,
    );
    if (initialized.protocolVersion !== 1) {
      throw new Error(
        `Unsupported sidecar protocol: ${initialized.protocolVersion}`,
      );
    }

    if (options.resume) {
      const listed = await client.call<{
        sessions?: Array<{ id: string }>;
      }>(
        "session.list",
        { workspaceRoot: options.workspace },
        20_000,
      );
      const latest = listed.sessions?.[0];
      if (latest) {
        await client.call(
          "session.open",
          {
            sessionId: latest.id,
            workspaceRoot: options.workspace,
          },
          20_000,
        );
      }
    }

    const snapshot = await client.call<SessionSnapshot>(
      "session.snapshot",
      {},
      20_000,
    );

    const instance = render(
      <App
        client={client}
        workspace={options.workspace}
        model={selection.compositeId}
        initialMode={snapshot.approvalMode ?? options.mode}
        initialEffort={options.effort}
        initialSnapshot={snapshot}
        initialPrompt={initialPrompt}
        initialNotice={
          apiKey
            ? undefined
            : "No API key configured. Type /config to set it."
        }
      />,
      {
        exitOnCtrlC: false,
        patchConsole: false,
      },
    );
    await instance.waitUntilExit();
  } finally {
    await client.close();
  }
}
