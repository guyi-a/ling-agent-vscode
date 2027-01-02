import assert from "node:assert/strict";
import test from "node:test";

import {
  isPlanToolName,
  planEntriesFromMarkdown,
  planTextFromTool,
} from "../acp/plan.js";
import type { TimelineEntry } from "../types.js";

test("planEntriesFromMarkdown maps checklist tasks and statuses", () => {
  const markdown = [
    "---",
    "status: ready",
    "---",
    "",
    "# 审核详情开发计划",
    "",
    "> 设计事实源：technical-design.md",
    "> 状态：待实施",
    "",
    "## 1. 方案确认",
    "",
    "- [x] **P01 核对接口**：确认字段。",
    "- [~] **F01 前端实现**：接入页面。依赖：P01。",
    "- [ ] **T01 补充测试**：覆盖回退路径。",
    "",
    "## 执行记录",
    "",
    "- 2027-01-01：完成开发计划编写。",
  ].join("\n");

  assert.deepEqual(planEntriesFromMarkdown(markdown), [
    {
      content: "**P01 核对接口**：确认字段。",
      priority: "medium",
      status: "completed",
    },
    {
      content: "**F01 前端实现**：接入页面。依赖：P01。",
      priority: "medium",
      status: "in_progress",
    },
    {
      content: "**T01 补充测试**：覆盖回退路径。",
      priority: "medium",
      status: "pending",
    },
  ]);
});

test("planEntriesFromMarkdown falls back to headings and first line", () => {
  assert.deepEqual(
    planEntriesFromMarkdown(
      [
        "# 开发计划",
        "## 1. 实现",
        "说明文字",
        "### 1.1 接口",
      ].join("\n"),
    ),
    [
      { content: "1. 实现", priority: "high", status: "pending" },
      { content: "1.1 接口", priority: "medium", status: "pending" },
    ],
  );
  assert.deepEqual(planEntriesFromMarkdown("# 单独标题"), [
    { content: "单独标题", priority: "high", status: "pending" },
  ]);
  assert.deepEqual(planEntriesFromMarkdown("只写一句话"), [
    { content: "只写一句话", priority: "medium", status: "pending" },
  ]);
  assert.deepEqual(planEntriesFromMarkdown("   \n"), []);
});

test("planTextFromTool prefers arguments and falls back to detail text", () => {
  const withArgs: TimelineEntry = {
    kind: "tool",
    runId: "run-1",
    tool: {
      id: "plan-1",
      name: "create_plan",
      arguments: { plan: "# 开发计划\n- [ ] 任务" },
    },
  };
  assert.equal(planTextFromTool(withArgs), "# 开发计划\n- [ ] 任务");
  const legacy: TimelineEntry = {
    kind: "tool",
    runId: "run-1",
    tool: {
      id: "plan-2",
      name: "update_plan",
      detail: { kind: "plan", path: ".agents/plans/x.md", text: "## 更新" },
    },
  };
  assert.equal(planTextFromTool(legacy), "## 更新");
  assert.equal(planTextFromTool({ kind: "tool", runId: "run-1" }), undefined);
  assert.equal(isPlanToolName("create_plan"), true);
  assert.equal(isPlanToolName("update_plan"), true);
  assert.equal(isPlanToolName("todo_write"), false);
});
