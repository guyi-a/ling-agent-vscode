import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_BACKGROUND_NOTICE_OUTPUT_CHARS,
  backgroundTaskMessageId,
  formatBackgroundCommandNotice,
  isTerminalBackgroundTaskStatus,
  parseBackgroundTask,
} from "../acp/background-tasks.js";

test("background task parsing requires an id and terminal statuses normalize", () => {
  assert.equal(parseBackgroundTask(null), undefined);
  assert.equal(parseBackgroundTask({}), undefined);
  assert.equal(parseBackgroundTask({ id: "  " }), undefined);
  assert.deepEqual(parseBackgroundTask({ id: "task-1", status: "running" }), {
    id: "task-1",
    status: "running",
  });
  assert.equal(isTerminalBackgroundTaskStatus("completed"), true);
  assert.equal(isTerminalBackgroundTaskStatus("failed"), true);
  assert.equal(isTerminalBackgroundTaskStatus("canceled"), true);
  assert.equal(isTerminalBackgroundTaskStatus("interrupted"), true);
  assert.equal(isTerminalBackgroundTaskStatus("running"), false);
  assert.equal(isTerminalBackgroundTaskStatus(undefined), false);
});

test("background command notices include status, exit code, output tail and log", () => {
  const completed = formatBackgroundCommandNotice({
    id: "task-1",
    description: "Build frontend",
    status: "completed",
    exitCode: 0,
    summary: "vite build finished",
    outputPath: "/ws/.agents/background/task-1.log",
  });
  assert.equal(
    completed,
    [
      "Background command completed: Build frontend",
      "Task: task-1 · exit code 0",
      "Output tail:",
      "vite build finished",
      "Log: /ws/.agents/background/task-1.log",
    ].join("\n"),
  );

  const failed = formatBackgroundCommandNotice({
    id: "task-2",
    description: "Run tests",
    status: "failed",
    exitCode: 2,
    summary: "test failed",
    error: "Command failed",
    logPath: "/ws/.agents/background/task-2.log",
  });
  assert.match(failed, /^Background command failed: Run tests\n/);
  assert.match(failed, /Task: task-2 · exit code 2/);
  assert.match(failed, /Error: Command failed/);
  assert.match(failed, /Output tail:\ntest failed/);
  assert.match(failed, /Log: \/ws\/\.agents\/background\/task-2\.log/);

  const cancelled = formatBackgroundCommandNotice({
    id: "task-3",
    description: "Dev server",
    status: "canceled",
    error: "Cancelled by the user.",
  });
  assert.match(cancelled, /^Background command cancelled: Dev server\n/);
  assert.match(cancelled, /^Task: task-3$/m);
  assert.match(cancelled, /Error: Cancelled by the user\./);
  assert.doesNotMatch(cancelled, /Output tail:/);
});

test("background command notices bound long output and use stable message ids", () => {
  const tail = "x".repeat(MAX_BACKGROUND_NOTICE_OUTPUT_CHARS + 50) + "END";
  const notice = formatBackgroundCommandNotice({
    id: "task-long",
    description: "Long output",
    status: "completed",
    summary: tail,
  });
  assert.ok(notice.includes("END"));
  assert.ok(!notice.includes("x".repeat(MAX_BACKGROUND_NOTICE_OUTPUT_CHARS + 1)));
  assert.equal(backgroundTaskMessageId("task-long"), "background-task:task-long");
});
