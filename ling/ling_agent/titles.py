"""Session title normalization and automatic first-message titles."""

from __future__ import annotations

import unicodedata
from pathlib import Path
from typing import Sequence

from ling_ai.types import TextContent, UserMessage

from .attachments import UserAttachment
from .selections import UserSelection

MAX_SESSION_TITLE_CHARS = 200


def normalize_session_title(value: object) -> str | None:
    """Collapse whitespace/control characters and bound a session title."""
    if not isinstance(value, str):
        return None
    parts: list[str] = []
    for char in value:
        if char in ("\u200c", "\u200d"):
            parts.append(char)
            continue
        category = unicodedata.category(char)
        if char.isspace():
            parts.append(" ")
        elif category.startswith("C"):
            continue
        else:
            parts.append(char)
    collapsed = " ".join("".join(parts).split())
    if not collapsed:
        return None
    if len(collapsed) > MAX_SESSION_TITLE_CHARS:
        collapsed = collapsed[:MAX_SESSION_TITLE_CHARS].rstrip()
    return collapsed or None


def derive_session_title(
    *,
    display_text: str | None,
    message: UserMessage,
    attachments: Sequence[UserAttachment] = (),
    selections: Sequence[UserSelection] = (),
    workspace_root: str | Path,
) -> str:
    """Pick a stable title from the first user message or its context."""
    candidates: list[str | None] = [display_text]
    content = message.content
    if isinstance(content, str):
        candidates.append(content)
    elif isinstance(content, list):
        candidates.append(
            "\n".join(
                block.text
                for block in content
                if isinstance(block, TextContent)
            )
        )
    candidates.extend(attachment.name for attachment in attachments)
    candidates.extend(selection.label for selection in selections)
    candidates.append(Path(workspace_root).name)
    for candidate in candidates:
        normalized = normalize_session_title(candidate)
        if normalized is not None:
            return normalized
    return "Session"


__all__ = [
    "MAX_SESSION_TITLE_CHARS",
    "derive_session_title",
    "normalize_session_title",
]
