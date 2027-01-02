"""Resolve explicit ``@path`` file mentions in user prompts."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from .workspace import Workspace, WorkspaceError

MAX_FILE_MENTIONS = 8
_TRAILING_PUNCTUATION = ".,;:!?)]}，。；：！？）】》」』”’\"'"
_CUT_CHARS = frozenset("，。；：！？、,;:!?)]}）】》」』\"'（([{")
_MENTION = re.compile(r'(?<![\w@])@(?:"([^"\n]+)"|([^\s@]+))')


@dataclass(slots=True, frozen=True)
class ReferencedFile:
    relative_path: str
    absolute_path: Path


def _strip_code(text: str) -> str:
    lines: list[str] = []
    fence: str | None = None
    for line in text.splitlines(keepends=True):
        stripped = line.lstrip()
        if fence is not None:
            if stripped.startswith(fence):
                fence = None
            lines.append("\n")
            continue
        if stripped.startswith("```") or stripped.startswith("~~~"):
            fence = "```" if stripped.startswith("```") else "~~~"
            lines.append("\n")
            continue
        lines.append(line)
    cleaned = "".join(lines)
    return re.sub(r"`[^`\n]*`", " ", cleaned)


def _candidates(raw: str, *, quoted: bool) -> tuple[str, ...]:
    if quoted:
        return (raw,) if raw else ()
    candidates: list[str] = []
    seen: set[str] = set()

    def add(value: str) -> None:
        if value and value not in seen:
            seen.add(value)
            candidates.append(value)

    add(raw)
    add(raw.rstrip(_TRAILING_PUNCTUATION))
    for index in sorted(
        (index for index, char in enumerate(raw) if char in _CUT_CHARS and index > 0),
        reverse=True,
    ):
        add(raw[:index].rstrip(_TRAILING_PUNCTUATION))
    return tuple(candidates)


def _resolve_candidate(
    workspace: Workspace,
    candidate: str,
) -> tuple[str, Path] | None:
    if not candidate:
        return None
    try:
        path = Path(candidate)
        if path.is_absolute():
            resolved = path.expanduser().resolve()
            relative = resolved.relative_to(workspace.root)
        else:
            resolved = workspace.resolve(candidate)
            relative = resolved.relative_to(workspace.root)
    except (WorkspaceError, OSError, ValueError):
        return None
    if not resolved.is_file():
        return None
    return relative.as_posix(), resolved


def resolve_file_mentions(
    workspace: Workspace,
    text: str,
    *,
    max_files: int = MAX_FILE_MENTIONS,
) -> tuple[ReferencedFile, ...]:
    """Resolve existing workspace files referenced as `@path` or `@"path with spaces"`."""
    if not text or "@" not in text or max_files < 1:
        return ()
    found: list[ReferencedFile] = []
    seen: set[Path] = set()
    for match in _MENTION.finditer(_strip_code(text)):
        quoted = match.group(1)
        raw = quoted if quoted is not None else (match.group(2) or "")
        for candidate in _candidates(raw, quoted=quoted is not None):
            resolved = _resolve_candidate(workspace, candidate)
            if resolved is None:
                continue
            relative, absolute = resolved
            if absolute in seen:
                break
            seen.add(absolute)
            found.append(
                ReferencedFile(
                    relative_path=relative,
                    absolute_path=absolute,
                )
            )
            break
        if len(found) >= max_files:
            break
    return tuple(found)


def format_referenced_files(files: tuple[ReferencedFile, ...]) -> str:
    if not files:
        return ""
    lines = [
        "Referenced files (read text with read_file; use "
        "extract_document_text for PDF/DOCX/PPTX):"
    ]
    for file in files:
        lines.append(
            f"- {file.relative_path} ({file.absolute_path})"
        )
    return "\n".join(lines)


__all__ = [
    "MAX_FILE_MENTIONS",
    "ReferencedFile",
    "format_referenced_files",
    "resolve_file_mentions",
]
