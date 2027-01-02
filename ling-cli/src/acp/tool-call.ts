import type { ApprovalRequest, JsonObject, TimelineEntry } from "../types.js";
import type { AcpToolCall } from "./protocol.js";

export type ToolCallSurface = "acp" | "orca";

export const TOOL_STATUS_RANK: Record<string, number> = {
  pending: 0,
  in_progress: 1,
  completed: 2,
  failed: 2,
};

const TOOL_KIND_BY_NAME: Record<string, string> = {
  read_file: "read",
  list_files: "read",
  write_file: "edit",
  edit_file: "edit",
  run_command: "execute",
  search: "search",
  search_codebase: "search",
  grep: "search",
  glob: "search",
  web_search: "search",
  web_fetch: "fetch",
  ask_user: "other",
  load_skill: "read",
  extract_document_text: "read",
  memory_list: "read",
  memory_write: "edit",
  memory_delete: "delete",
  browser_bridge: "other",
  computer_list: "read",
  computer_observe: "read",
  computer_screenshot: "read",
  computer_focus: "other",
  computer_launch: "other",
  computer_act: "other",
  computer_stop: "other",
  create_plan: "other",
  update_plan: "other",
  todo_write: "other",
  spawn_subagent: "other",
};

const ORCA_TOOL_NAMES: Record<string, string> = {
  list_files: "list",
  search_codebase: "search",
  load_skill: "Skill",
  extract_document_text: "Read",
  create_plan: "CreatePlan",
  update_plan: "UpdatePlan",
  todo_write: "TodoWrite",
  spawn_subagent: "Task",
  ask_user: "AskUserQuestion",
};

const TOOL_STATUS: Record<string, string> = {
  requested: "pending",
  waiting: "pending",
  running: "in_progress",
  completed: "completed",
  success: "completed",
  failed: "failed",
  cancelled: "failed",
};

export function toolStatusRank(status: string): number {
  return TOOL_STATUS_RANK[status] ?? 0;
}

export function isTerminalToolStatus(status: string): boolean {
  return toolStatusRank(status) >= 2;
}

export function toolCallIdForEntry(
  entry: TimelineEntry,
  index: number,
): string {
  return (
    String(entry.tool?.id ?? "") || `${entry.runId ?? "run"}:${index}`
  );
}

export function toolStatus(entry: TimelineEntry): string {
  const status = String(entry.tool?.status ?? "pending").toLowerCase();
  return TOOL_STATUS[status] ?? "in_progress";
}

function toolKind(toolName: string, fallback: string): string {
  const name = toolName.trim() || fallback.trim();
  return TOOL_KIND_BY_NAME[name] ?? "other";
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function rawString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function toolDescription(args: JsonObject | undefined): string | undefined {
  return nonEmptyString(args?.description);
}

function toolTitle(
  tool: NonNullable<TimelineEntry["tool"]>,
  args: JsonObject | undefined,
  name: string | undefined,
): string {
  return (
    toolDescription(args) ??
    nonEmptyString(tool.target) ??
    nonEmptyString(tool.action) ??
    name ??
    nonEmptyString(tool.name) ??
    "tool"
  );
}

function toolContent(
  tool: NonNullable<TimelineEntry["tool"]>,
): { content?: unknown[]; outputText: string } {
  const structured =
    tool.output !== undefined || tool.error !== undefined;
  if (!structured) {
    if (tool.details && tool.details.length > 0) {
      return {
        content: tool.details.map((line) => ({
          type: "content",
          content: { type: "text", text: line },
        })),
        outputText: tool.details.join("\n"),
      };
    }
    return { outputText: "" };
  }
  const output = rawString(tool.output) ?? "";
  const error = rawString(tool.error) ?? "";
  const parts: string[] = [];
  if (output) {
    parts.push(output);
  }
  if (error && error !== output) {
    parts.push(error);
  }
  const outputText = parts.join("\n");
  if (!outputText) {
    return { outputText: "" };
  }
  return {
    content: [
      {
        type: "content",
        content: { type: "text", text: outputText },
      },
    ],
    outputText,
  };
}

function toolRawOutput(
  tool: NonNullable<TimelineEntry["tool"]>,
): unknown {
  const raw: JsonObject = {};
  const detail = isJsonObject(tool.detail) ? tool.detail : undefined;
  const exitCode =
    typeof tool.exitCode === "number" && Number.isFinite(tool.exitCode)
      ? tool.exitCode
      : typeof detail?.exitCode === "number" &&
          Number.isFinite(detail.exitCode)
        ? detail.exitCode
        : undefined;
  if (exitCode !== undefined) {
    raw.exitCode = exitCode;
  }
  for (const key of ["timedOut", "cancelled", "truncated"] as const) {
    if (tool[key] === true || detail?.[key] === true) {
      raw[key] = true;
    }
  }
  const mode =
    nonEmptyString(tool.mode) ?? nonEmptyString(detail?.mode);
  if (mode) {
    raw.mode = mode;
  }
  const taskId =
    nonEmptyString(tool.taskId) ?? nonEmptyString(detail?.taskId);
  if (taskId) {
    raw.taskId = taskId;
  }
  const logPath =
    nonEmptyString(tool.logPath) ?? nonEmptyString(detail?.logPath);
  if (logPath) {
    raw.logPath = logPath;
  }
  const status = nonEmptyString(detail?.status);
  if (status) {
    raw.status = status;
  }
  return Object.keys(raw).length > 0 ? raw : undefined;
}

function isBackgroundCommandTool(
  tool: NonNullable<TimelineEntry["tool"]>,
): boolean {
  const detail = isJsonObject(tool.detail) ? tool.detail : undefined;
  const mode =
    nonEmptyString(tool.mode) ?? nonEmptyString(detail?.mode);
  return mode === "background";
}

function pathOnly(args: JsonObject | undefined): unknown {
  const path = nonEmptyString(args?.path);
  return path ? { path } : args;
}

function mapWriteFileForOrca(
  tool: NonNullable<TimelineEntry["tool"]>,
  args: JsonObject,
  status: string,
): { name: string; rawInput: unknown } {
  const path = nonEmptyString(args.path);
  const failed = status === "failed" || status === "cancelled";
  if (failed) {
    return { name: "write_file", rawInput: pathOnly(args) };
  }
  const content = rawString(args.content);
  const meta = tool.writeMeta;
  if (path && content !== undefined) {
    if (meta?.previousExists === false) {
      return {
        name: "Write",
        rawInput: { file_path: path, content },
      };
    }
    if (
      meta?.previousExists === true &&
      meta.previousTruncated !== true &&
      typeof meta.previousContent === "string"
    ) {
      return {
        name: "Edit",
        rawInput: {
          file_path: path,
          old_string: meta.previousContent,
          new_string: content,
        },
      };
    }
  }
  if (path) {
    return { name: "write_file", rawInput: pathOnly(args) };
  }
  return { name: "write_file", rawInput: args };
}

function mapEditFileForOrca(
  args: JsonObject,
  status: string,
): { name: string; rawInput: unknown } {
  const path = nonEmptyString(args.path);
  const failed = status === "failed" || status === "cancelled";
  if (failed) {
    return { name: "edit_file", rawInput: pathOnly(args) };
  }
  const oldText = rawString(args.old_text);
  const newText = rawString(args.new_text);
  if (path && oldText !== undefined && newText !== undefined) {
    return {
      name: "Edit",
      rawInput: {
        file_path: path,
        old_string: oldText,
        new_string: newText,
      },
    };
  }
  if (path) {
    return { name: "edit_file", rawInput: pathOnly(args) };
  }
  return { name: "edit_file", rawInput: args };
}

function mapMcpToolNameForOrca(rawName: string): string {
  if (!rawName.startsWith("mcp_") || rawName.startsWith("mcp__")) {
    return rawName;
  }
  const rest = rawName.slice("mcp_".length);
  return /^[^\s]+?__\S+$/.test(rest) ? `mcp__${rest}` : rawName;
}

function mapOrcaToolName(rawName: string): string {
  return ORCA_TOOL_NAMES[rawName] ?? mapMcpToolNameForOrca(rawName);
}

function clipDisplayText(value: string, max = 80): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) {
    return collapsed;
  }
  return `${collapsed.slice(0, max - 1).trimEnd()}…`;
}

function basenameOfPath(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? value;
}

function firstPlanLine(value: string): string | undefined {
  for (const line of value.split(/\r?\n/)) {
    const text = line.trim().replace(/^#+\s*/, "").trim();
    if (text) {
      return clipDisplayText(text);
    }
  }
  return undefined;
}

function firstQuestionText(args: JsonObject | undefined): string | undefined {
  const questions = args?.questions;
  if (!Array.isArray(questions)) {
    return undefined;
  }
  for (const item of questions) {
    if (!isJsonObject(item)) {
      continue;
    }
    const text = nonEmptyString(item.question);
    if (text) {
      return clipDisplayText(text);
    }
  }
  return undefined;
}

function questionCount(args: JsonObject | undefined): number {
  const questions = args?.questions;
  return Array.isArray(questions) ? questions.length : 0;
}

function computerDisplaySummary(
  rawName: string,
  args: JsonObject | undefined,
): string {
  const windowId = nonEmptyString(args?.window_id) ?? "window";
  const app = nonEmptyString(args?.app);
  switch (rawName) {
    case "computer_list":
      return "List windows";
    case "computer_observe":
      return `Observe ${windowId}`;
    case "computer_screenshot":
      return `Screenshot ${windowId}`;
    case "computer_focus":
      return `Focus ${windowId}`;
    case "computer_launch":
      return `Launch ${app ?? "app"}`;
    case "computer_act":
      return `Act on ${windowId}`;
    case "computer_stop":
      return "Stop computer control";
    default:
      return rawName.replace(/^computer_/, "Computer ");
  }
}

function browserDisplaySummary(args: JsonObject | undefined): string {
  const action = nonEmptyString(args?.action);
  const target =
    nonEmptyString(args?.url) ??
    nonEmptyString(args?.page_id) ??
    nonEmptyString(args?.browser_id) ??
    nonEmptyString(args?.selector);
  if (action && target) {
    return clipDisplayText(`Browser ${action} ${target}`);
  }
  if (action) {
    return clipDisplayText(`Browser ${action}`);
  }
  if (target) {
    return clipDisplayText(`Browser ${target}`);
  }
  return "Browser";
}

function orcaDisplayDescription(
  rawName: string,
  args: JsonObject | undefined,
): string | undefined {
  switch (rawName) {
    case "load_skill": {
      const name = nonEmptyString(args?.name);
      return name ? clipDisplayText(name) : undefined;
    }
    case "ask_user": {
      const first = firstQuestionText(args);
      if (first) {
        return first;
      }
      const count = questionCount(args);
      return count > 0
        ? `${count} question${count === 1 ? "" : "s"}`
        : undefined;
    }
    case "browser_bridge": {
      if (!args) {
        return undefined;
      }
      const hasDetail =
        nonEmptyString(args.action) ??
        nonEmptyString(args.url) ??
        nonEmptyString(args.page_id) ??
        nonEmptyString(args.browser_id) ??
        nonEmptyString(args.selector);
      return hasDetail ? browserDisplaySummary(args) : undefined;
    }
    case "computer_list":
    case "computer_observe":
    case "computer_screenshot":
    case "computer_focus":
    case "computer_launch":
    case "computer_act":
    case "computer_stop":
      return computerDisplaySummary(rawName, args);
    case "create_plan":
    case "update_plan": {
      const plan = nonEmptyString(args?.plan);
      return plan ? firstPlanLine(plan) ?? "plan" : undefined;
    }
    case "memory_list":
    case "memory_delete":
      return memoryToolTitle(rawName, args);
    default:
      return undefined;
  }
}

function orcaToolTitle(
  rawName: string,
  args: JsonObject | undefined,
  fallbackTarget?: string,
): string | undefined {
  if (args) {
    const memory = memoryToolTitle(rawName, args);
    if (memory) {
      return memory;
    }
  } else if (rawName.startsWith("memory_") && fallbackTarget) {
    return clipDisplayText(fallbackTarget);
  }
  switch (rawName) {
    case "load_skill": {
      const name = nonEmptyString(args?.name) ?? fallbackTarget;
      return name ? `Load skill: ${clipDisplayText(name)}` : "Load skill";
    }
    case "ask_user": {
      const summary =
        (args ? orcaDisplayDescription(rawName, args) : undefined) ??
        fallbackTarget ??
        "Ask user";
      return clipDisplayText(
        summary === "Ask user" ? summary : `Ask user: ${summary}`,
      );
    }
    case "browser_bridge":
      return clipDisplayText(
        args && orcaDisplayDescription(rawName, args)
          ? browserDisplaySummary(args)
          : fallbackTarget ?? "Browser",
      );
    case "computer_list":
    case "computer_observe":
    case "computer_screenshot":
    case "computer_focus":
    case "computer_launch":
    case "computer_act":
    case "computer_stop":
      return clipDisplayText(
        args
          ? computerDisplaySummary(rawName, args)
          : fallbackTarget ?? computerDisplaySummary(rawName, undefined),
      );
    case "create_plan":
    case "update_plan": {
      const summary =
        (args ? orcaDisplayDescription(rawName, args) : undefined) ??
        fallbackTarget ??
        "plan";
      return clipDisplayText(
        `${rawName === "create_plan" ? "Create plan" : "Update plan"}: ${summary}`,
      );
    }
    case "spawn_subagent": {
      const description =
        nonEmptyString(args?.description) ?? fallbackTarget;
      return description
        ? `Subagent: ${clipDisplayText(description)}`
        : "Subagent";
    }
    case "extract_document_text": {
      const path = nonEmptyString(args?.path) ?? fallbackTarget;
      return path
        ? `Extract text: ${clipDisplayText(basenameOfPath(path))}`
        : "Extract text";
    }
    case "web_search": {
      const query = nonEmptyString(args?.query) ?? fallbackTarget;
      return query ? `Search: ${clipDisplayText(query)}` : undefined;
    }
    case "web_fetch": {
      const url = nonEmptyString(args?.url) ?? fallbackTarget;
      return url ? `Fetch: ${clipDisplayText(url)}` : undefined;
    }
    default:
      return undefined;
  }
}

function withDisplayDescription(
  rawInput: unknown,
  description: string | undefined,
): unknown {
  if (
    !description ||
    !isJsonObject(rawInput) ||
    nonEmptyString(rawInput.description)
  ) {
    return rawInput;
  }
  return { ...rawInput, description };
}

function memoryToolTitle(
  rawName: string,
  args: JsonObject | undefined,
): string | undefined {
  if (rawName === "memory_list") {
    const scope = nonEmptyString(args?.scope) ?? "all";
    return `List ${scope} memories`;
  }
  if (rawName === "memory_write" || rawName === "memory_delete") {
    const scope = nonEmptyString(args?.scope) ?? "workspace";
    const name = nonEmptyString(args?.name) ?? "memory";
    return rawName === "memory_write"
      ? `Write ${scope} memory ${name}`
      : `Delete ${scope} memory ${name}`;
  }
  return undefined;
}

function memoryApprovalTitle(
  rawName: string,
  args: JsonObject | undefined,
): string | undefined {
  if (rawName === "memory_list") {
    const scope = nonEmptyString(args?.scope) ?? "all";
    return `List ${scope} memories?`;
  }
  if (rawName === "memory_write" || rawName === "memory_delete") {
    const scope = nonEmptyString(args?.scope) ?? "workspace";
    const name = nonEmptyString(args?.name) ?? "memory";
    return rawName === "memory_write"
      ? `Write ${scope} memory "${name}"?`
      : `Delete ${scope} memory "${name}"?`;
  }
  return undefined;
}

function parseJsonObject(value: unknown): JsonObject | undefined {
  if (typeof value !== "string" || !value.trim()) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

type OrcaSubagentInfo = {
  description?: string;
  subagentType: string;
  summary?: string;
  error?: string;
  mode?: string;
  taskId?: string;
  status?: string;
};

function orcaSubagentInfo(
  tool: NonNullable<TimelineEntry["tool"]>,
): OrcaSubagentInfo {
  const detail = isJsonObject(tool.detail) ? tool.detail : undefined;
  const output = parseJsonObject(tool.output);
  return {
    description:
      nonEmptyString(detail?.description) ??
      nonEmptyString(output?.description),
    subagentType:
      nonEmptyString(detail?.subagentType) ??
      nonEmptyString(output?.subagentType) ??
      "explore",
    summary:
      nonEmptyString(detail?.summary) ??
      nonEmptyString(output?.summary),
    error:
      nonEmptyString(tool.error) ??
      nonEmptyString(detail?.error) ??
      nonEmptyString(output?.error),
    mode: nonEmptyString(detail?.mode) ?? nonEmptyString(output?.mode),
    taskId:
      nonEmptyString(detail?.taskId) ?? nonEmptyString(output?.taskId),
    status:
      nonEmptyString(detail?.status) ?? nonEmptyString(output?.status),
  };
}

function mapSubagentForOrca(
  tool: NonNullable<TimelineEntry["tool"]>,
  args: JsonObject | undefined,
): { name: string; rawInput: JsonObject } {
  const info = orcaSubagentInfo(tool);
  const rawInput: JsonObject = { ...(args ?? {}) };
  if (!nonEmptyString(rawInput.description) && info.description) {
    rawInput.description = info.description;
  }
  if (!nonEmptyString(rawInput.subagent_type)) {
    rawInput.subagent_type = info.subagentType;
  }
  return { name: "Task", rawInput };
}

function mapToolForOrca(
  tool: NonNullable<TimelineEntry["tool"]>,
  rawName: string,
  args: JsonObject | undefined,
  status: string,
): { name: string | undefined; rawInput: unknown } {
  if (rawName === "spawn_subagent") {
    return mapSubagentForOrca(tool, args);
  }
  if (!args) {
    return {
      name: mapOrcaToolName(rawName) || undefined,
      rawInput: tool.detail ?? undefined,
    };
  }
  switch (rawName) {
    case "write_file":
      return mapWriteFileForOrca(tool, args, status);
    case "edit_file":
      return mapEditFileForOrca(args, status);
    case "list_files":
      return { name: "list", rawInput: args };
    case "search_codebase":
      return { name: "search", rawInput: args };
    default: {
      const description = orcaDisplayDescription(rawName, args);
      return {
        name: mapOrcaToolName(rawName) || undefined,
        rawInput: withDisplayDescription(args, description),
      };
    }
  }
}

function orcaSubagentResult(
  tool: NonNullable<TimelineEntry["tool"]>,
  status: string,
): { content?: unknown[]; rawOutput?: unknown } | undefined {
  if (status !== "completed" && status !== "failed" && status !== "cancelled") {
    return undefined;
  }
  const info = orcaSubagentInfo(tool);
  const rawOutput = toolRawOutput(tool);
  const textBlock = (text: string): unknown[] => [
    {
      type: "content",
      content: { type: "text", text },
    },
  ];
  if (status === "failed" || status === "cancelled") {
    const message =
      info.error ??
      info.summary ??
      `The ${info.subagentType} subagent failed.`;
    return { content: textBlock(message), rawOutput };
  }
  if (info.summary) {
    return { content: textBlock(info.summary), rawOutput };
  }
  if (info.mode === "background") {
    const details = [
      info.taskId ? `task ${info.taskId}` : undefined,
      info.status ? `status ${info.status}` : undefined,
    ].filter(Boolean);
    return {
      content: textBlock(
        `Started background subagent${details.length ? ` (${details.join(", ")})` : ""}.`,
      ),
      rawOutput,
    };
  }
  return { content: undefined, rawOutput };
}

type OrcaDiffBlock = {
  type: "diff";
  path: string;
  oldText: string;
  newText: string;
};

type OrcaApprovalMapping = {
  name: string | undefined;
  rawInput: unknown;
  title?: string;
  diff?: OrcaDiffBlock;
};

// Keep the duplicated diff preview small enough that Orca's 64 KiB detail bound
// does not cut it before its approval-change parser sees the whole patch.
const ORCA_EDIT_DIFF_MAX_BYTES = 32 * 1024;
const ORCA_EDIT_INVISIBLE = /[\s\p{Cc}\p{Default_Ignorable_Code_Point}]+/gu;
// Labels Orca's approval-change parser would rewrite or reject.
const ORCA_DIFF_UNSAFE_LABEL =
  /^(?:update|edit|add|create|write|delete|remove|move|rename) /;

/**
 * Orca parses an approval diff from a unified patch generated from one
 * existing-file edit. Skip inputs whose preview would be misleading,
 * whole-file-only, or unparseable; those keep the real rawInput JSON detail.
 */
function orcaEditApprovalDiff(
  path: string,
  oldText: string,
  newText: string,
): OrcaDiffBlock | undefined {
  if (
    !path ||
    path.includes("\n") ||
    path.includes("\r") ||
    oldText === "" ||
    newText === "" ||
    oldText === newText
  ) {
    return undefined;
  }
  if (
    Buffer.byteLength(oldText) + Buffer.byteLength(newText) >
    ORCA_EDIT_DIFF_MAX_BYTES
  ) {
    return undefined;
  }
  if (
    oldText.replace(ORCA_EDIT_INVISIBLE, "") ===
    newText.replace(ORCA_EDIT_INVISIBLE, "")
  ) {
    return undefined;
  }
  return { type: "diff", path, oldText, newText };
}

function orcaEditApprovalTitle(path: string): string {
  return ORCA_DIFF_UNSAFE_LABEL.test(path) || path.includes(" -> ")
    ? path
    : "Edit";
}

function mapApprovalForOrca(
  rawName: string,
  args: JsonObject | undefined,
): OrcaApprovalMapping {
  if (!args) {
    return {
      name: mapOrcaToolName(rawName) || undefined,
      rawInput: undefined,
    };
  }
  switch (rawName) {
    case "write_file": {
      const path = nonEmptyString(args.path);
      const content = rawString(args.content);
      return path && content !== undefined
        ? {
            name: "Write",
            rawInput: { file_path: path, content },
          }
        : { name: "write_file", rawInput: args };
    }
    case "edit_file": {
      const path = nonEmptyString(args.path);
      const oldText = rawString(args.old_text);
      const newText = rawString(args.new_text);
      if (path && oldText !== undefined && newText !== undefined) {
        const diff = orcaEditApprovalDiff(path, oldText, newText);
        return {
          name: "Edit",
          rawInput: {
            file_path: path,
            old_string: oldText,
            new_string: newText,
          },
          ...(diff
            ? { title: orcaEditApprovalTitle(path), diff }
            : {}),
        };
      }
      return { name: "edit_file", rawInput: args };
    }
    case "list_files":
      return { name: "list", rawInput: args };
    case "search_codebase":
      return { name: "search", rawInput: args };
    default:
      return {
        name: mapOrcaToolName(rawName) || undefined,
        rawInput: args,
      };
  }
}

export function toolCallFromEntry(
  entry: TimelineEntry,
  index: number,
  surface: ToolCallSurface,
): AcpToolCall | null {
  const tool = entry.tool;
  if (!tool) {
    return null;
  }
  const toolCallId = toolCallIdForEntry(entry, index);
  const rawName = nonEmptyString(tool.name) ?? "";
  const args = isJsonObject(tool.arguments) ? tool.arguments : undefined;
  const status = toolStatus(entry);
  const mapped =
    surface === "orca"
      ? mapToolForOrca(tool, rawName, args, status)
      : {
          name: rawName || undefined,
          rawInput: args ?? tool.detail ?? undefined,
        };
  let content = toolContent(tool).content;
  let rawOutput = toolRawOutput(tool);
  if (surface === "orca" && rawName === "spawn_subagent") {
    const subagent = orcaSubagentResult(tool, status);
    if (subagent) {
      content = subagent.content;
      rawOutput = subagent.rawOutput;
    }
  }
  let title =
    (surface === "orca"
      ? orcaToolTitle(rawName, args, nonEmptyString(tool.target))
      : undefined) ?? toolTitle(tool, args, mapped.name);
  if (
    surface === "orca" &&
    rawName === "run_command" &&
    isBackgroundCommandTool(tool)
  ) {
    title = `Background: ${clipDisplayText(title, 80)}`;
  }
  return {
    toolCallId,
    title,
    ...(mapped.name ? { name: mapped.name } : {}),
    kind: toolKind(rawName, String(tool.action ?? "")),
    status,
    ...(content ? { content } : {}),
    ...(mapped.rawInput !== undefined
      ? { rawInput: mapped.rawInput }
      : {}),
    ...(rawOutput !== undefined ? { rawOutput } : {}),
  };
}

function approvalTitle(approval: ApprovalRequest): string {
  return (
    [approval.tool, approval.action, approval.target]
      .filter((part) => typeof part === "string" && part.trim())
      .join(" ") || "Permission requested"
  );
}

export function permissionToolCallFromApproval(
  approval: ApprovalRequest,
  surface: ToolCallSurface,
): AcpToolCall {
  const rawName = nonEmptyString(approval.tool) ?? "";
  const args = isJsonObject(approval.arguments)
    ? approval.arguments
    : undefined;
  const toolCallId = nonEmptyString(approval.callId) ?? approval.id;
  const kind = toolKind(rawName, String(approval.action ?? ""));
  const content = approval.reason
    ? [
        {
          type: "content",
          content: { type: "text", text: approval.reason },
        },
      ]
    : undefined;
  if (surface === "orca") {
    const mapped = mapApprovalForOrca(rawName, args);
    const title = memoryApprovalTitle(rawName, args) ?? mapped.title;
    const blocks = [
      ...(content ?? []),
      ...(mapped.diff ? [mapped.diff] : []),
    ];
    return {
      toolCallId,
      ...(title ? { title } : {}),
      ...(mapped.name ? { name: mapped.name } : {}),
      kind,
      status: "pending",
      ...(blocks.length > 0 ? { content: blocks } : {}),
      ...(mapped.rawInput !== undefined
        ? { rawInput: mapped.rawInput }
        : {}),
    };
  }
  return {
    toolCallId,
    title: approvalTitle(approval),
    ...(rawName ? { name: rawName } : {}),
    kind,
    status: "pending",
    ...(content ? { content } : {}),
    ...(args ?? approval.arguments
      ? { rawInput: args ?? approval.arguments }
      : {}),
  };
}

export function toolCallPayloadSignature(call: AcpToolCall): string {
  return JSON.stringify({
    name: call.name ?? null,
    title: call.title ?? null,
    kind: call.kind,
    status: call.status,
    rawInput: call.rawInput ?? null,
    content: call.content ?? null,
    rawOutput: call.rawOutput ?? null,
  });
}
