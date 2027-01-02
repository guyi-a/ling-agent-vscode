/** Minimal ACP (Agent Client Protocol) wire types used by `ling acp`.
 *
 * Orca is the ACP client; this file intentionally models only the subset the
 * bridge speaks so we keep the four runtime dependencies unchanged (no zod).
 */

import { fileURLToPath } from "node:url";

export const ACP_PROTOCOL_VERSION = 1;

export const ACP_PROMPT_CAPABILITIES = {
  image: true,
  audio: false,
  embeddedContext: false,
} as const;

export const ACP_SESSION_CAPABILITIES = {
  resume: {},
  delete: {},
  close: {},
  list: {},
  fork: {},
} as const;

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
  title?: string;
  name?: string;
  kind: string;
  status: string;
  content?: unknown[];
  rawInput?: unknown;
  rawOutput?: unknown;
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
  resume: "session/resume",
  delete: "session/delete",
  close: "session/close",
  list: "session/list",
  fork: "session/fork",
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

export interface AcpPromptImage {
  data: string;
  mimeType: string;
}

export interface ParsedPromptContent {
  text: string;
  images: AcpPromptImage[];
  segments: string[];
}

function fileUriToPath(uri: string): string | null {
  if (!uri || !uri.startsWith("file:")) {
    return null;
  }
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

/** Convert ACP prompt content blocks into Ling text plus image blocks.
 *
 * Images stay as raw base64 here; the bridge validates and writes them under
 * `.agents/attachments` before sending the sidecar only a relative path.
 * Resource links/text resources become readable text; unsupported blocks
 * become a short notice instead of silently disappearing or leaking payloads.
 */
export function parsePromptContent(blocks: unknown): ParsedPromptContent {
  if (!Array.isArray(blocks)) {
    return { text: "", images: [], segments: [] };
  }
  const parts: string[] = [];
  const segments: string[] = [];
  const addPart = (value: string): void => {
    parts.push(value);
    segments.push(value);
  };
  const images: AcpPromptImage[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") {
      continue;
    }
    const record = block as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type : "";
    if (type === "text") {
      if (typeof record.text === "string") {
        addPart(record.text);
      }
      continue;
    }
    if (type === "image") {
      if (
        typeof record.data === "string" &&
        typeof record.mimeType === "string"
      ) {
        images.push({ data: record.data, mimeType: record.mimeType });
      } else {
        addPart("[Invalid image content block omitted.]");
      }
      continue;
    }
    if (type === "resource_link") {
      const uri = typeof record.uri === "string" ? record.uri : "";
      const name =
        typeof record.name === "string" && record.name.trim()
          ? record.name.trim()
          : "";
      const description =
        typeof record.description === "string" && record.description.trim()
          ? record.description.trim()
          : "";
      const localPath = fileUriToPath(uri);
      const target = localPath ?? uri;
      if (target) {
        const label = name || target;
        addPart(
          [
            `Referenced resource: ${target}`,
            label !== target ? `Name: ${label}` : "",
            description ? `Description: ${description}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      } else {
        addPart("[Unsupported resource_link block omitted.]");
      }
      continue;
    }
    if (type === "resource") {
      const resource = record.resource;
      if (resource && typeof resource === "object") {
        const value = resource as Record<string, unknown>;
        const uri = typeof value.uri === "string" ? value.uri : "";
        const mimeType =
          typeof value.mimeType === "string" ? value.mimeType : "";
        if (typeof value.text === "string") {
          addPart(uri ? `Resource: ${uri}\n${value.text}` : value.text);
          continue;
        }
        if (
          typeof value.blob === "string" &&
          mimeType.trim().toLowerCase().startsWith("image/")
        ) {
          images.push({ data: value.blob, mimeType });
          continue;
        }
      }
      addPart("[Unsupported embedded resource block omitted.]");
      continue;
    }
    if (type === "audio") {
      addPart("[Audio content is not supported and was omitted.]");
      continue;
    }
    if (type) {
      addPart(
        `[Unsupported content block omitted: ${type.slice(0, 64)}]`,
      );
    }
  }
  return { text: parts.join("\n").trim(), images, segments };
}

/** Text-only compatibility helper for callers that do not handle images. */
export function promptText(blocks: unknown): string {
  return parsePromptContent(blocks).text;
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
  /** Optional Orca link to the running `ask_user` tool call. */
  toolCallId?: string;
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
