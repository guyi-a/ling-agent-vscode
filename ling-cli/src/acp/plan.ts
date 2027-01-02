import type { JsonObject, TimelineEntry } from "../types.js";

export type AcpPlanEntryStatus = "pending" | "in_progress" | "completed";
export type AcpPlanEntryPriority = "high" | "medium" | "low";

export interface AcpPlanEntry {
  content: string;
  priority: AcpPlanEntryPriority;
  status: AcpPlanEntryStatus;
}

const PLAN_TOOL_NAMES = new Set(["create_plan", "update_plan"]);
const MAX_PLAN_ENTRIES = 100;
const CHECKBOX =
  /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX~])\]\s+(.+?)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/;

export function isPlanToolName(name: string): boolean {
  return PLAN_TOOL_NAMES.has(name);
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function planTextFromTool(entry: TimelineEntry): string | undefined {
  const tool = entry.tool;
  if (!tool) {
    return undefined;
  }
  const args = isJsonObject(tool.arguments) ? tool.arguments : undefined;
  const plan = args?.plan;
  if (typeof plan === "string" && plan.trim()) {
    return plan;
  }
  const detail = isJsonObject(tool.detail) ? tool.detail : undefined;
  const text = detail?.text;
  return typeof text === "string" && text.trim() ? text : undefined;
}

function checkboxStatus(mark: string): AcpPlanEntryStatus {
  if (mark === "x" || mark === "X") {
    return "completed";
  }
  if (mark === "~") {
    return "in_progress";
  }
  return "pending";
}

function planLines(markdown: string): string[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex(
      (line, index) => index > 0 && line.trim() === "---",
    );
    if (end > 0) {
      return lines.slice(end + 1);
    }
  }
  return lines;
}

/**
 * Project a Ling development-plan Markdown document onto ACP plan entries.
 * Orca's generic ACP dialect renders these as a plan-document checklist.
 */
export function planEntriesFromMarkdown(markdown: string): AcpPlanEntry[] {
  const lines = planLines(markdown);
  const tasks: AcpPlanEntry[] = [];
  for (const line of lines) {
    const match = CHECKBOX.exec(line);
    const content = match?.[2]?.trim();
    if (match && content) {
      tasks.push({
        content,
        priority: "medium",
        status: checkboxStatus(match[1] ?? " "),
      });
      if (tasks.length >= MAX_PLAN_ENTRIES) {
        return tasks;
      }
    }
  }
  if (tasks.length > 0) {
    return tasks;
  }

  const headings: {
    level: number;
    content: string;
  }[] = [];
  for (const line of lines) {
    const match = HEADING.exec(line);
    const content = match?.[2]?.trim();
    if (match && content) {
      headings.push({
        level: match[1]?.length ?? 1,
        content,
      });
    }
  }
  const selectedHeadings =
    headings.some((heading) => heading.level >= 2)
      ? headings.filter((heading) => heading.level >= 2)
      : headings;
  if (selectedHeadings.length > 0) {
    return selectedHeadings
      .slice(0, MAX_PLAN_ENTRIES)
      .map((heading) => ({
        content: heading.content,
        priority: heading.level <= 2 ? "high" : "medium",
        status: "pending",
      }));
  }

  const firstLine = lines.find((line) => line.trim());
  return firstLine
    ? [
        {
          content: firstLine.trim(),
          priority: "medium",
          status: "pending",
        },
      ]
    : [];
}
