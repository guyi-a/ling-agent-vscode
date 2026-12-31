/** Minimal ACP (Agent Client Protocol) wire types used by `ling acp`.
 *
 * Orca is the ACP client; this file intentionally models only the subset the
 * bridge speaks so we keep the four runtime dependencies unchanged (no zod).
 */

export const ACP_PROTOCOL_VERSION = 1;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: number | string | null; result: unknown }
  | { jsonrpc: "2.0"; id: number | string | null; error: JsonRpcError };

export interface ContentBlock {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface PromptRequest {
  sessionId: string;
  prompt: ContentBlock[];
}

export interface NewSessionRequest {
  cwd: string;
  mcpServers?: unknown[];
  additionalDirectories?: string[];
}

export type StopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";

export interface AcpToolCall {
  toolCallId: string;
  title: string;
  kind: string;
  status: string;
  content?: unknown[];
  rawInput?: unknown;
  locations?: unknown[];
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export const ACP_METHODS = {
  initialize: "initialize",
  authenticate: "authenticate",
  newSession: "session/new",
  prompt: "session/prompt",
  cancel: "session/cancel",
  setMode: "session/set_mode",
  setConfigOption: "session/set_config_option",
  setModel: "session/set_model",
  update: "session/update",
  requestPermission: "session/request_permission",
  /** Client method: an ACP form question the person answers in the client UI. */
  elicitation: "elicitation/create",
} as const;

/** ACP allows text blocks plus richer blocks; the bridge only consumes text. */
export function promptText(blocks: unknown): string {
  if (!Array.isArray(blocks)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") {
      continue;
    }
    const record = block as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
    }
  }
  return parts.join("\n").trim();
}

export interface ElicitationChoice {
  const: string;
  title?: string;
  description?: string;
}

export interface ElicitationProperty {
  type: "string" | "boolean" | "array" | "number" | "integer";
  title?: string;
  description?: string;
  enum?: string[];
  oneOf?: ElicitationChoice[];
  items?: { enum?: string[]; anyOf?: ElicitationChoice[] };
  default?: unknown;
  minLength?: number;
}

/** The ACP form request an agent sends so the client shows its question card. */
export interface ElicitationFormRequest {
  sessionId: string;
  mode: "form";
  message: string;
  requestedSchema: {
    properties: Record<string, ElicitationProperty>;
    required?: string[];
  };
}

export type ElicitationResponse =
  | { action: "accept"; content: Record<string, unknown> }
  | { action: "cancel" };
