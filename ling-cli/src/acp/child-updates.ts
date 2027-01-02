import type { JsonObject } from "../types.js";

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function childScopedToolCallId(
  childSessionId: string,
  callId: string,
): string {
  return `${childSessionId}:${callId || "tool"}`;
}

export function traceEntryErrorMessage(entry: JsonObject): string | undefined {
  if (entry.kind !== "error") {
    return undefined;
  }
  return nonEmptyString(entry.message) ?? "The subagent failed.";
}

/**
 * Translate a sidecar subagent trace entry into ACP session updates that
 * Orca accepts inside an `orca/session/child_update` update frame.
 */
export function traceEntryToChildUpdates(
  childSessionId: string,
  entry: JsonObject,
): JsonObject[] {
  const kind = nonEmptyString(entry.kind) ?? "";
  if (kind === "assistant") {
    const entryId = nonEmptyString(entry.id);
    const messageId = entryId ? `${childSessionId}:${entryId}` : undefined;
    const updates: JsonObject[] = [];
    const thinking =
      typeof entry.thinking === "string" ? entry.thinking : "";
    if (thinking.trim()) {
      updates.push({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: thinking },
        ...(messageId ? { messageId: `${messageId}:thinking` } : {}),
      });
    }
    const text = typeof entry.text === "string" ? entry.text : "";
    if (text) {
      updates.push({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
        ...(messageId ? { messageId } : {}),
      });
    }
    return updates;
  }
  if (kind === "tool_call") {
    const callId = nonEmptyString(entry.id) ?? "tool";
    const name = nonEmptyString(entry.name) ?? "tool";
    return [
      {
        sessionUpdate: "tool_call",
        toolCallId: childScopedToolCallId(childSessionId, callId),
        title: name,
        name,
        kind: "other",
        status: "in_progress",
        ...(entry.arguments !== undefined
          ? { rawInput: entry.arguments }
          : {}),
      },
    ];
  }
  if (kind === "tool_result") {
    const callId = nonEmptyString(entry.id) ?? "tool";
    const output =
      typeof entry.output === "string" ? entry.output : "";
    return [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: childScopedToolCallId(childSessionId, callId),
        status: entry.isError === true ? "failed" : "completed",
        ...(output
          ? {
              content: [
                {
                  type: "content",
                  content: { type: "text", text: output },
                },
              ],
            }
          : {}),
      },
    ];
  }
  return [];
}
