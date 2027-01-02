import type { BackgroundTask, JsonObject } from "../types.js";

/** Keep completion notices readable even if a sidecar sends an oversized tail. */
export const MAX_BACKGROUND_NOTICE_OUTPUT_CHARS = 4000;

const TERMINAL_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "canceled",
  "interrupted",
]);

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clipTail(value: string, limit: number): string {
  if (value.length <= limit) {
    return value;
  }
  return `…${value.slice(value.length - limit + 1)}`;
}

export function parseBackgroundTask(value: unknown): BackgroundTask | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }
  const id = nonEmptyString(value.id);
  if (!id) {
    return undefined;
  }
  return { ...value, id };
}

export function isBackgroundCommandTask(task: BackgroundTask): boolean {
  return task.kind === "command";
}

export function isTerminalBackgroundTaskStatus(
  status: string | undefined,
): boolean {
  return (
    typeof status === "string" &&
    TERMINAL_STATUSES.has(status.trim().toLowerCase())
  );
}

/** Stable assistant-message id so replaying a notice in Orca revises one row. */
export function backgroundTaskMessageId(taskId: string): string {
  return `background-task:${taskId}`;
}

/**
 * Human-readable terminal notice for a background command. Orca's generic
 * ACP dialect has no native background-task channel, so terminal state is
 * delivered as a thread-scoped assistant message instead of a fake tool row.
 */
export function formatBackgroundCommandNotice(task: BackgroundTask): string {
  const id = nonEmptyString(task.id) ?? "task";
  const description = nonEmptyString(task.description) ?? id;
  const rawStatus = nonEmptyString(task.status)?.toLowerCase() ?? "finished";
  const status = rawStatus === "canceled" ? "cancelled" : rawStatus;
  const exitCode =
    typeof task.exitCode === "number" && Number.isFinite(task.exitCode)
      ? task.exitCode
      : undefined;
  const lines = [
    `Background command ${status}: ${description}`,
    `Task: ${id}${
      exitCode === undefined ? "" : ` · exit code ${exitCode}`
    }`,
  ];
  const error = nonEmptyString(task.error);
  const summary = nonEmptyString(task.summary);
  if (error) {
    lines.push(
      `Error: ${clipTail(error, MAX_BACKGROUND_NOTICE_OUTPUT_CHARS)}`,
    );
  }
  if (summary && summary !== error) {
    lines.push(
      `Output tail:\n${clipTail(summary, MAX_BACKGROUND_NOTICE_OUTPUT_CHARS)}`,
    );
  }
  const logPath = nonEmptyString(task.outputPath) ?? nonEmptyString(task.logPath);
  if (logPath) {
    lines.push(`Log: ${logPath}`);
  }
  return lines.join("\n");
}
