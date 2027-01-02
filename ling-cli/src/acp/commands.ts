import type { JsonObject } from "../types.js";

export interface SkillSummary {
  name: string;
  description: string;
  argumentHint?: string;
  userInvocable?: boolean;
  disableModelInvocation?: boolean;
}

export interface CommandSummary {
  name: string;
  description: string;
  argumentHint?: string;
}

export interface AvailableCommand {
  name: string;
  description: string;
  input?: { hint: string };
  _meta?: JsonObject;
}

export interface SkillPayload extends JsonObject {
  ok?: boolean;
  name?: string;
  description?: string;
  body?: string;
  skill_path?: string;
  scripts_path?: string;
  truncated?: boolean;
  message?: string;
  available?: string[];
  argument_hint?: string;
  user_invocable?: boolean;
  allowed_tools?: unknown;
}

export interface CommandPayload extends JsonObject {
  ok?: boolean;
  name?: string;
  description?: string;
  body?: string;
  command_path?: string;
  truncated?: boolean;
  message?: string;
  available?: string[];
  argument_hint?: string;
}

export interface SlashCommand {
  name: string;
  args: string;
}

export interface LocatedSlashCommand {
  command: SlashCommand;
  prefix: string;
}

const COMMAND_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_COMMAND_NAME_CHARS = 64;
const MAX_COMMAND_DESCRIPTION = 1024;
const MAX_ARGUMENT_HINT_CHARS = 120;

export function isValidCommandName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= MAX_COMMAND_NAME_CHARS &&
    COMMAND_NAME.test(name)
  );
}

/** Orca host commands and Ling-owned commands that skills must not shadow. */
export const RESERVED_COMMAND_NAMES: ReadonlySet<string> = new Set([
  "clear",
  "compact",
  "new",
  "mcp",
  "model",
  "effort",
  "rename",
  "name",
  "title",
  "context",
  "plan",
]);

export const BUILTIN_COMMANDS: readonly AvailableCommand[] = [
  {
    name: "compact",
    description: "Compact the conversation context",
  },
  {
    name: "rename",
    description: "Rename the current conversation",
    input: { hint: "<title>" },
  },
  {
    name: "context",
    description: "Show context window usage breakdown",
    _meta: { "orca/context-report": "omp-v1" },
  },
  {
    name: "plan",
    description: "Enter Plan mode and create a development plan",
    input: { hint: "[task or technical design]" },
  },
];

/** Parse `/name [args]`; args keep internal newlines and are trimmed at the ends. */
export function parseSlashCommand(text: string): SlashCommand | null {
  const match = /^\s*\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) {
    return null;
  }
  const name = match[1] ?? "";
  if (!name) {
    return null;
  }
  return {
    name,
    args: (match[2] ?? "").trim(),
  };
}

export function isRenameCommandName(name: string): boolean {
  const lowered = name.toLowerCase();
  return lowered === "rename" || lowered === "name" || lowered === "title";
}

export function isCompactCommandName(name: string): boolean {
  return name.toLowerCase() === "compact";
}

export function isContextCommandName(name: string): boolean {
  return name.toLowerCase() === "context";
}

export function isPlanCommandName(name: string): boolean {
  return name.toLowerCase() === "plan";
}

function readOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "yes", "1", "on"].includes(normalized)) {
      return true;
    }
    if (["false", "no", "0", "off"].includes(normalized)) {
      return false;
    }
  }
  return undefined;
}

function normalizeArgumentHint(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return undefined;
  }
  if (normalized.length <= MAX_ARGUMENT_HINT_CHARS) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_ARGUMENT_HINT_CHARS - 1).trimEnd()}…`;
}

export function parseSkillsList(result: unknown): SkillSummary[] {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return [];
  }
  const raw = (result as JsonObject).skills;
  if (!Array.isArray(raw)) {
    return [];
  }
  const skills: SkillSummary[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.name !== "string" ||
      typeof record.description !== "string"
    ) {
      continue;
    }
    const argumentHint = normalizeArgumentHint(
      record.argumentHint ?? record.argument_hint,
    );
    const userInvocable =
      readOptionalBoolean(record.userInvocable) ??
      readOptionalBoolean(record.user_invocable);
    const disableModelInvocation =
      readOptionalBoolean(record.disableModelInvocation) ??
      readOptionalBoolean(record.disable_model_invocation);
    skills.push({
      name: record.name.trim(),
      description: record.description.trim(),
      ...(argumentHint ? { argumentHint } : {}),
      ...(userInvocable === undefined ? {} : { userInvocable }),
      ...(disableModelInvocation === undefined
        ? {}
        : { disableModelInvocation }),
    });
  }
  return skills;
}

export function parseCommandsList(result: unknown): CommandSummary[] {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return [];
  }
  const raw = (result as JsonObject).commands;
  if (!Array.isArray(raw)) {
    return [];
  }
  const commands: CommandSummary[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.name !== "string" ||
      typeof record.description !== "string"
    ) {
      continue;
    }
    const argumentHint = normalizeArgumentHint(
      record.argumentHint ?? record.argument_hint,
    );
    commands.push({
      name: record.name.trim(),
      description: record.description.trim(),
      ...(argumentHint ? { argumentHint } : {}),
    });
  }
  return commands;
}

function normalizeDescription(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_COMMAND_DESCRIPTION) {
    return collapsed;
  }
  return collapsed.slice(0, MAX_COMMAND_DESCRIPTION).trimEnd();
}

function planBuiltinCommand(planMode: boolean): AvailableCommand {
  if (planMode) {
    return {
      name: "plan",
      description: "Exit plan mode",
    };
  }
  return {
    name: "plan",
    description: "Enter Plan mode and create a development plan",
    input: { hint: "[task or technical design]" },
  };
}

/** Validate, reserve and dedupe commands before exposing ACP commands. */
export function buildAvailableCommands(
  skills: readonly SkillSummary[],
  options: {
    planMode?: boolean;
    commands?: readonly CommandSummary[];
  } = {},
): {
  commands: AvailableCommand[];
  skillNames: Map<string, string>;
  commandNames: Map<string, string>;
} {
  const commands: AvailableCommand[] = [];
  const skillNames = new Map<string, string>();
  const commandNames = new Map<string, string>();
  const seen = new Set<string>();
  for (const builtin of BUILTIN_COMMANDS) {
    const source =
      builtin.name === "plan"
        ? planBuiltinCommand(options.planMode === true)
        : builtin;
    const key = source.name.toLowerCase();
    seen.add(key);
    commands.push({
      ...source,
      ...(source.input ? { input: { ...source.input } } : {}),
      ...(source._meta ? { _meta: { ...source._meta } } : {}),
    });
  }
  for (const command of options.commands ?? []) {
    const name =
      typeof command.name === "string" ? command.name.trim() : "";
    if (!isValidCommandName(name)) {
      continue;
    }
    const key = name.toLowerCase();
    if (RESERVED_COMMAND_NAMES.has(key) || seen.has(key)) {
      continue;
    }
    const description =
      typeof command.description === "string"
        ? normalizeDescription(command.description)
        : "";
    if (!description) {
      continue;
    }
    seen.add(key);
    commandNames.set(key, name);
    const argumentHint = normalizeArgumentHint(command.argumentHint);
    commands.push({
      name,
      description,
      input: { hint: argumentHint ?? "[arguments]" },
    });
  }
  for (const skill of skills) {
    const name = typeof skill.name === "string" ? skill.name.trim() : "";
    if (
      !name ||
      name.length > 64 ||
      !COMMAND_NAME.test(name)
    ) {
      continue;
    }
    const key = name.toLowerCase();
    if (RESERVED_COMMAND_NAMES.has(key) || seen.has(key)) {
      continue;
    }
    const description =
      typeof skill.description === "string"
        ? normalizeDescription(skill.description)
        : "";
    if (!description) {
      continue;
    }
    seen.add(key);
    skillNames.set(key, name);
    if (skill.userInvocable === false) {
      continue;
    }
    const argumentHint = normalizeArgumentHint(skill.argumentHint);
    commands.push({
      name,
      description,
      input: { hint: argumentHint ?? "[arguments]" },
    });
  }
  return { commands, skillNames, commandNames };
}

/** Locate a known slash command at the start, or in the person's last block. */
export function locateSlashCommand(
  text: string,
  segments: readonly string[],
  isKnown: (name: string) => boolean,
): LocatedSlashCommand | null {
  const full = parseSlashCommand(text);
  if (full) {
    return { command: full, prefix: "" };
  }
  const parts = segments.length > 0 ? segments : [text];
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (typeof part !== "string" || !part.trim()) {
      continue;
    }
    const parsed = parseSlashCommand(part.trim());
    if (parsed && isKnown(parsed.name)) {
      const prefix = parts
        .slice(0, index)
        .filter(
          (item): item is string =>
            typeof item === "string" && item.trim().length > 0,
        )
        .join("\n");
      return { command: parsed, prefix };
    }
    break;
  }
  return null;
}

export interface ContextBreakdownCategory {
  id?: string;
  name?: string;
  tokens?: number;
}

function nonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function contextCategoryLabel(
  category: ContextBreakdownCategory,
): string | null {
  const id =
    typeof category.id === "string"
      ? category.id.trim().toLowerCase()
      : "";
  const rawName =
    typeof category.name === "string" ? category.name.trim() : "";
  if (id === "autocompact_buffer" || rawName.toLowerCase() === "autocompact buffer") {
    return "Auto-compact buf";
  }
  if (id === "free_space" || rawName.toLowerCase() === "free space") {
    return "Free";
  }
  if (rawName) {
    return rawName;
  }
  const byId: Record<string, string> = {
    messages: "Messages",
    system_prompt: "System prompt",
    system_tools: "System tools",
    memory_files: "Memory files",
    skills: "Skills",
    mcp_tools: "MCP tools",
    mcp_instructions: "MCP instructions",
    custom_agents: "Custom agents",
  };
  return byId[id] ?? null;
}

/** Render a context breakdown in OMP's /context text format, which Orca parses. */
export function formatOmpContextReport(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as JsonObject;
  const windowTokens = record.contextWindowTokens;
  if (!nonNegativeInteger(windowTokens) || windowTokens <= 0) {
    return null;
  }
  const rawCategories = Array.isArray(record.categories)
    ? record.categories
    : [];
  const rows: Array<{ label: string; tokens: number }> = [];
  for (const item of rawCategories) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const category = item as ContextBreakdownCategory;
    if (!nonNegativeInteger(category.tokens)) {
      continue;
    }
    const label = contextCategoryLabel(category);
    if (!label) {
      continue;
    }
    if (category.tokens > 0) {
      rows.push({ label, tokens: category.tokens });
    }
  }
  const usedTokens = nonNegativeInteger(record.usedTokens)
    ? record.usedTokens
    : rows
        .filter(
          (row) => row.label !== "Auto-compact buf" && row.label !== "Free",
        )
        .reduce((sum, row) => sum + row.tokens, 0);
  if (rows.length === 0) {
    return null;
  }
  const percentages = rows.map((row) =>
    Math.round((row.tokens / windowTokens) * 100),
  );
  const usedPercent = Math.round((usedTokens / windowTokens) * 100);
  const labelWidth = Math.max(12, ...rows.map((row) => row.label.length));
  const barWidth = 20;
  const lines = [
    `Context window: ${windowTokens} tokens (${usedPercent}% used)`,
  ];
  rows.forEach((row, index) => {
    const filled = Math.max(
      0,
      Math.min(
        barWidth,
        Math.round((row.tokens / windowTokens) * barWidth),
      ),
    );
    const bar =
      "█".repeat(filled) + "░".repeat(barWidth - filled);
    lines.push(
      `  ${row.label.padEnd(labelWidth)} [${bar}] ${percentages[index]}% ${row.tokens} tokens`,
    );
  });
  return lines.join("\n");
}

function splitSkillArguments(args: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let hasToken = false;
  for (const char of args) {
    if (escaped) {
      current += char;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      hasToken = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += char;
    hasToken = true;
  }
  if (escaped) {
    current += "\\";
    hasToken = true;
  }
  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

function substituteSkillArguments(
  body: string,
  args: string,
): { body: string; substituted: boolean } {
  let substituted = false;
  const replaced = body.replace(
    /\$(?:\{ARGUMENTS\}|ARGUMENTS|\{([1-9]\d*)\}|([1-9]\d*))/g,
    (match, braced?: string, plain?: string) => {
      substituted = true;
      if (match.includes("ARGUMENTS")) {
        return args;
      }
      const index = Number.parseInt(braced ?? plain ?? "0", 10);
      const positional = splitSkillArguments(args);
      return index >= 1 && index <= positional.length
        ? positional[index - 1]!
        : "";
    },
  );
  return { body: replaced, substituted };
}

function allowedToolsOf(payload: SkillPayload): string[] {
  if (!Array.isArray(payload.allowed_tools)) {
    return [];
  }
  return payload.allowed_tools
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => Boolean(item));
}

export function formatSkillPrompt(
  payload: SkillPayload | null | undefined,
  args: string,
): string | null {
  if (!payload || payload.ok !== true) {
    return null;
  }
  const name =
    typeof payload.name === "string" ? payload.name.trim() : "";
  const body = typeof payload.body === "string" ? payload.body : "";
  if (!name || !body) {
    return null;
  }
  const description =
    typeof payload.description === "string"
      ? payload.description.trim()
      : "";
  const skillPath =
    typeof payload.skill_path === "string"
      ? payload.skill_path.trim()
      : "";
  const scriptsPath =
    typeof payload.scripts_path === "string"
      ? payload.scripts_path.trim()
      : "";
  const allowedTools = allowedToolsOf(payload);
  const lines = [`The user invoked the skill \`${name}\`.`];
  if (description) {
    lines.push(`Description: ${description}`);
  }
  if (skillPath) {
    lines.push(`Skill path: ${skillPath}`);
  }
  if (scriptsPath) {
    lines.push(`Scripts path: ${scriptsPath}`);
  }
  if (allowedTools.length > 0) {
    lines.push(`Allowed tools: ${allowedTools.join(", ")}`);
  }
  const substituted = substituteSkillArguments(body, args);
  if (!substituted.substituted) {
    lines.push("", "User arguments:", args || "(none)");
  }
  lines.push("", "Skill instructions:", substituted.body);
  if (payload.truncated === true) {
    lines.push("", "[skill body truncated]");
  }
  return lines.join("\n");
}

export function formatCustomCommandPrompt(
  payload: CommandPayload | null | undefined,
  args: string,
): string | null {
  if (!payload || payload.ok !== true) {
    return null;
  }
  const name =
    typeof payload.name === "string" ? payload.name.trim() : "";
  const body = typeof payload.body === "string" ? payload.body : "";
  if (!name || !body) {
    return null;
  }
  const description =
    typeof payload.description === "string"
      ? payload.description.trim()
      : "";
  const lines = [`The user invoked custom command \`${name}\`.`];
  if (description) {
    lines.push(`Description: ${description}`);
  }
  const substituted = substituteSkillArguments(body, args);
  if (!substituted.substituted) {
    lines.push("", "User arguments:", args || "(none)");
  }
  lines.push("", "Command instructions:", substituted.body);
  if (payload.truncated === true) {
    lines.push("", "[command body truncated]");
  }
  return lines.join("\n");
}
