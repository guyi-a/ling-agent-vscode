// Detects Orca's prepended conversation-context blocks. Portable fork/rewind and
// provider handoffs carry prior history ahead of the person's new message; a
// fresh Ling session should not overwrite the Orca chat's existing title with
// the first post-fork prompt.

const CONTINUE_OPENING =
  "Continue work from the prior Orca session using the context below.";
const NEXT_MESSAGE_OPENING =
  "The saved chat history below provides context for the new user message that follows it.";
const READ_ONLY_LINE =
  "The prior provider session is read-only context; do not resume or modify it.";
const HANDOFF_PREAMBLE_PREFIX =
  "[Conversation context carried over from an earlier agent in this chat.";
const HANDOFF_CLOSER_PREFIX = "[End of prior conversation context.";

function hasContinuationHeader(text: string): boolean {
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length - 1; index += 1) {
    const line = lines[index]?.trim();
    if (
      (line === CONTINUE_OPENING || line === NEXT_MESSAGE_OPENING) &&
      lines[index + 1]?.trim() === READ_ONLY_LINE
    ) {
      return true;
    }
  }
  return false;
}

export function isOrcaContinuationContextBlock(text: string): boolean {
  if (!text.trim()) {
    return false;
  }
  if (hasContinuationHeader(text)) {
    return true;
  }
  const trimmed = text.trimStart();
  return (
    trimmed.startsWith(HANDOFF_PREAMBLE_PREFIX) &&
    trimmed.includes(HANDOFF_CLOSER_PREFIX)
  );
}

/** True when Orca prepended continuation context ahead of the person's message. */
export function hasOrcaContinuationContext(
  segments: readonly string[],
): boolean {
  const nonEmpty = segments.filter((segment) => segment.trim());
  if (nonEmpty.length < 2) {
    return false;
  }
  return nonEmpty
    .slice(0, -1)
    .some((segment) => isOrcaContinuationContextBlock(segment));
}
