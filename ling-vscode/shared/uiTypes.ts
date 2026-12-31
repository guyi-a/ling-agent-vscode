import type { ApiProtocol } from "./apiProtocol";

export type { ApiProtocol } from "./apiProtocol";

export type ApprovalMode = "manual" | "accept-write" | "auto" | "plan";

export type ToolAction =
  | "Read"
  | "Edit"
  | "Run"
  | "Skill"
  | "Plan"
  | "Todo"
  | "Subagent"
  | "Browser"
  | "Computer"
  | "Web"
  | "Memory"
  | "MCP";

export type ToolStatus =
  | "Running"
  | "Waiting"
  | "Completed"
  | "Failed"
  | "Cancelled";

export interface ToolDiffRow {
  type: "context" | "add" | "remove";
  oldLine?: number;
  newLine?: number;
  text: string;
}

export type SubagentTraceEntry =
  | {
      kind: "assistant";
      id: string;
      text: string;
      thinking?: string;
    }
  | {
      kind: "tool_call";
      id: string;
      name: string;
      arguments: Record<string, unknown>;
    }
  | {
      kind: "tool_result";
      id: string;
      name: string;
      output?: string;
      isError: boolean;
    }
  | {
      kind: "error";
      message: string;
    };

export type ToolDetail =
  | {
      kind: "diff";
      path: string;
      rows: ToolDiffRow[];
      added: number;
      removed: number;
      truncated?: boolean;
    }
  | {
      kind: "io";
      input?: string;
      output?: string;
      error?: string;
      exitCode?: number;
      mode?: "foreground" | "background";
      taskId?: string;
      logPath?: string;
      status?: string;
    }
  | {
      kind: "text";
      text: string;
    }
  | {
      kind: "computer";
      operation:
        | "list"
        | "observe"
        | "screenshot"
        | "launch"
        | "focus"
        | "act"
        | "stop";
      windowId?: string;
      title?: string;
      app?: string;
      pid?: number;
      timedOut?: boolean;
      reused?: boolean;
      foreground?: boolean;
      restored?: boolean;
      observationId?: string;
      captureId?: string;
      width?: number;
      height?: number;
      scale?: number;
      method?: string;
      snapshotId?: string;
      nodeCount?: number;
      complete?: boolean;
      truncated?: boolean;
      windowCount?: number;
      displayCount?: number;
      preview?: string;
      error?: string;
    }
  | {
      kind: "plan";
      path: string;
      text: string;
    }
  | {
      kind: "todo";
      todos: ToolTodoItem[];
    }
  | {
      kind: "subagent";
      description: string;
      subagentType: string;
      mode: "foreground" | "background";
      taskId?: string;
      status?: string;
      summary?: string;
      trace?: SubagentTraceEntry[];
      error?: string;
    }
  | {
      kind: "memory";
      operation: "list" | "write" | "delete";
      scope?: MemoryScope;
      name?: string;
      path?: string;
      memories?: MemoryDetailItem[];
      diagnostics?: string[];
      ok: boolean;
      error?: string;
    }
  | {
      kind: "skill";
      name: string;
      description: string;
      body: string;
      skillPath: string;
      scriptsPath?: string;
      truncated?: boolean;
      ok: boolean;
      error?: string;
    };

export interface MemoryDetailItem {
  name: string;
  description: string;
  scope: MemoryScope;
  alwaysApply: boolean;
  globs: string[];
  path: string;
}

export interface ToolTodoItem {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
}

export interface ToolCall {
  id: string;
  name?: string;
  action: ToolAction;
  target: string;
  status: ToolStatus;
  details: string[];
  detail?: ToolDetail;
}

export type ApprovalAllowAlways =
  | { kind: "mode"; mode: ApprovalMode; label: string }
  | { kind: "command"; label: string };

export interface ComputerTakeoverInfo {
  app?: string;
  windowId?: string;
  windowTitle?: string;
  firstAction?: string;
}

export interface ApprovalRequest {
  id: string;
  tool: string;
  action: ToolAction;
  target: string;
  reason: string;
  arguments?: Record<string, unknown>;
  effectDigest: string;
  details: string[];
  allowAlways?: ApprovalAllowAlways;
  kind?: "computer-takeover";
  computer?: ComputerTakeoverInfo;
}

export interface ApprovalResult {
  id: string;
  approvalId: string;
  approved: boolean;
  target: string;
  action: ToolAction;
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface AskUserQuestion {
  id: string;
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

export interface QuestionRequest {
  callId: string;
  questions: AskUserQuestion[];
}

export interface AskUserAnswer {
  id: string;
  selected?: string[];
  custom?: string;
}

export interface QueuedMessage {
  id: string;
  text: string;
  attachmentCount: number;
}

export type UserSelectionKind = "editor" | "terminal" | "chat";

export interface UserSelectionRef {
  kind: UserSelectionKind;
  label: string;
  text: string;
  lineCount: number;
  path?: string;
  startLine?: number;
  endLine?: number;
}

export interface UserSelectionView extends UserSelectionRef {
  id: string;
}

export interface UserSelectionSummary {
  kind: UserSelectionKind;
  label: string;
  lineCount: number;
  path?: string;
  startLine?: number;
  endLine?: number;
}

export interface CompactionItem {
  id: string;
  compactionId: string;
  replacedCount: number;
}

export type TimelineRunStatus =
  | "running"
  | "completed"
  | "cancelled"
  | "error";

export interface TimelineRunView {
  id: string;
  status: TimelineRunStatus;
  startedAt?: number;
  completedAt?: number;
  changes?: WorkspaceChangeSummary[];
  changesReverted?: boolean;
}

export interface WorkspaceChangeSummary {
  path: string;
  added: number;
  removed: number;
}

export type UserAttachmentKind = "image" | "file";

export interface UserAttachmentRef {
  relativePath: string;
  name: string;
  mediaType: string;
  kind?: UserAttachmentKind;
}

export interface UserAttachmentView extends UserAttachmentRef {
  uri?: string;
}

export interface TimelineMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  thinkingDone?: boolean;
  thinkingStartedAt?: number;
  thinkingDurationMs?: number;
  streaming: boolean;
  attachments?: UserAttachmentView[];
  selections?: UserSelectionSummary[];
}

export interface BackgroundTaskView {
  id: string;
  sessionId: string;
  toolCallId: string;
  description: string;
  status: string;
  kind?: "subagent" | "command";
  exitCode?: number | null;
  outputPath?: string | null;
  summary?: string | null;
  error?: string | null;
  createdAt: number;
  startedAt?: number | null;
  completedAt?: number | null;
}

export interface BackgroundTaskNoticeView {
  id: string;
  description: string;
  status: string;
  kind?: "subagent" | "command";
  exitCode?: number | null;
  logPath?: string | null;
  summary?: string | null;
  error?: string | null;
}

export type TimelineEntry =
  | {
      kind: "message";
      message: TimelineMessage;
      runId?: string;
    }
  | {
      kind: "tool";
      tool: ToolCall;
      runId?: string;
    }
  | {
      kind: "approval";
      approval: ApprovalResult;
      runId?: string;
    }
  | {
      kind: "compaction";
      compaction: CompactionItem;
      runId?: string;
    }
  | {
      kind: "task-notification";
      id: string;
      tasks: BackgroundTaskNoticeView[];
      runId?: string;
    };

export type RunPhase =
  | "idle"
  | "running"
  | "waiting_approval"
  | "cancelled"
  | "failed";

export interface ControlSessionView {
  id: string;
  app: string;
  windowTitle: string;
  windowId?: string;
  startedAt: number;
  expiresAt: number;
  idleExpiresAt: number;
}

export interface SessionSnapshot {
  phase: RunPhase;
  entries: TimelineEntry[];
  runs?: TimelineRunView[];
  pendingApprovals: ApprovalRequest[];
  pendingQuestions?: QuestionRequest[];
  queuedMessages?: QueuedMessage[];
  backgroundTasks?: BackgroundTaskView[];
  computerSession?: ControlSessionView | null;
  error?: string | null;
  sessionId?: string;
  readOnly?: boolean;
  approvalMode?: ApprovalMode;
}

export interface HistorySession {
  id: string;
  title: string;
  workspaceRoot: string;
  updatedAt: number;
  status: string;
  snippet?: string;
}

export type EffortLevel =
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export type DiffView = "inline" | "sideBySide";

export interface SkillStatus {
  name: string;
  source: "builtin" | "global" | "workspace";
  path: string;
}

export type MemoryScope = "workspace" | "global";

export interface MemoryStatus {
  name: string;
  description: string;
  path: string;
  relativePath: string;
  scope: MemoryScope;
  alwaysApply: boolean;
  globs: string[];
  error?: string;
}

export type McpServerState =
  | "connected"
  | "configured"
  | "not-connected"
  | "needs-auth"
  | "disabled"
  | "error";

export interface McpServerStatus {
  name: string;
  kind: "stdio" | "http";
  target: string;
  enabled: boolean;
  state: McpServerState;
  auth: "none" | "oauth";
  authorized?: boolean;
  toolCount: number;
  tools: string[];
  error?: string;
}

export interface McpIssue {
  name?: string;
  message: string;
}

export interface IndexStatus {
  files: number;
  totalFiles: number;
  chunks: number;
  vectors: number;
  indexedFiles: number;
  percent: number;
  model: string | null;
}

export interface IndexBuildStats extends IndexStatus {
  embedded: number;
  error?: string;
}

export interface ProviderModelView {
  id: string;
  label?: string;
  contextWindowTokens?: number;
  defaultEffort?: EffortLevel;
  supportsVision?: boolean;
}

export interface ProviderView {
  id: string;
  name: string;
  api: ApiProtocol;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  models: ProviderModelView[];
}

export interface SettingsView {
  activeProviderId: string;
  activeModelId: string;
  providers: ProviderView[];
  apiKey: string;
  model: string;
  baseUrl: string;
  api: ApiProtocol;
  effort: EffortLevel;
  diffView: DiffView;
  maxSteps: number;
  maxParallelTools: number;
  commandTimeoutSeconds: number;
  approvalTimeoutSeconds: number;
  contextWindowTokens: number;
  keepLastUserTurns: number;
  embeddingModel: string;
  embeddingBaseUrl: string;
  embeddingApiKey: string;
  computerUseEnabled: boolean;
  computerSessionTtlSeconds: number;
  computerSessionIdleSeconds: number;
  computerDeniedApps: string;
  computerAuditEnabled: boolean;
  skills: SkillStatus[];
  memories: MemoryStatus[];
  memoryDiagnostics: string[];
  mcpServers: McpServerStatus[];
  mcpIssues: McpIssue[];
  mcpConfigPath: string;
}

export interface TimelineState extends SessionSnapshot {
  error: string | null;
  subagentTraces: Record<string, SubagentTraceEntry[]>;
  backgroundTasks: BackgroundTaskView[];
}
