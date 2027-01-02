import assert from "node:assert/strict";
import test from "node:test";

import {
  childScopedToolCallId,
  traceEntryErrorMessage,
  traceEntryToChildUpdates,
} from "../acp/child-updates.js";

test("child trace updates map assistant text and thinking", () => {
  assert.deepEqual(
    traceEntryToChildUpdates("child-1", {
      kind: "assistant",
      id: "assistant-1",
      text: "Found auth",
      thinking: "Searching source",
    }),
    [
      {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Searching source" },
        messageId: "child-1:assistant-1:thinking",
      },
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Found auth" },
        messageId: "child-1:assistant-1",
      },
    ],
  );
});

test("child trace updates map tool calls and results with scoped ids", () => {
  assert.equal(childScopedToolCallId("child-1", "read-1"), "child-1:read-1");
  assert.deepEqual(
    traceEntryToChildUpdates("child-1", {
      kind: "tool_call",
      id: "read-1",
      name: "read_file",
      arguments: { path: "a.txt" },
    }),
    [
      {
        sessionUpdate: "tool_call",
        toolCallId: "child-1:read-1",
        title: "read_file",
        name: "read_file",
        kind: "other",
        status: "in_progress",
        rawInput: { path: "a.txt" },
      },
    ],
  );
  assert.deepEqual(
    traceEntryToChildUpdates("child-1", {
      kind: "tool_result",
      id: "read-1",
      name: "read_file",
      output: "hello",
      isError: false,
    }),
    [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "child-1:read-1",
        status: "completed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "hello" },
          },
        ],
      },
    ],
  );
  assert.deepEqual(
    traceEntryToChildUpdates("child-1", {
      kind: "tool_result",
      id: "read-2",
      name: "read_file",
      output: "",
      isError: true,
    }),
    [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "child-1:read-2",
        status: "failed",
      },
    ],
  );
});

test("child trace error messages and unknown entries degrade safely", () => {
  assert.equal(
    traceEntryErrorMessage({ kind: "error", message: "boom" }),
    "boom",
  );
  assert.equal(traceEntryErrorMessage({ kind: "error" }), "The subagent failed.");
  assert.equal(traceEntryErrorMessage({ kind: "assistant" }), undefined);
  assert.deepEqual(
    traceEntryToChildUpdates("child-1", { kind: "unknown" }),
    [],
  );
});
