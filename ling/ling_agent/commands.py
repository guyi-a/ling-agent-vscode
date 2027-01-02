"""User-defined prompt commands stored in ``.agents/commands/*.md``."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

from .skills import (
    _normalize_argument_hint,
    _parse_frontmatter,
    _substitute_skill_arguments,
)

COMMANDS_DIRECTORY = ".agents/commands"
GLOBAL_COMMANDS_ROOT_ENV = "LING_GLOBAL_COMMANDS_ROOT"
MAX_COMMAND_FILE_BYTES = 256_000
MAX_COMMAND_NAME_CHARS = 64
MAX_COMMAND_DESCRIPTION_CHARS = 240
MAX_COMMAND_BODY_CHARS = 50_000
_COMMAND_NAME_PATTERN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_SLASH_COMMAND = re.compile(r"^\s*/([^\s/]+)(?:\s+([\s\S]*))?$")
RESERVED_COMMAND_NAMES = frozenset(
    {
        "attach",
        "changes",
        "clear",
        "compact",
        "config",
        "context",
        "details",
        "detach",
        "effort",
        "exit",
        "help",
        "history",
        "index",
        "index-status",
        "last",
        "mcp",
        "mode",
        "model",
        "name",
        "new",
        "plan",
        "quit",
        "rename",
        "status",
        "stop-task",
        "tasks",
        "title",
    }
)


@dataclass(slots=True, frozen=True)
class CustomCommand:
    name: str
    description: str
    body: str
    path: Path
    argument_hint: str | None = None


@dataclass(slots=True, frozen=True)
class CommandLoadResult:
    commands: tuple[CustomCommand, ...]
    diagnostics: tuple[str, ...]
    roots: tuple[Path, ...] = ()


def workspace_commands_root(workspace_root: str | Path) -> Path:
    return Path(workspace_root) / COMMANDS_DIRECTORY


def global_commands_root() -> Path:
    override = os.environ.get(GLOBAL_COMMANDS_ROOT_ENV, "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".agents" / "commands"


def _normalize_description(raw: str, body: str, name: str) -> str:
    description = " ".join(raw.split()).strip()
    if not description:
        first = next(
            (line.strip() for line in body.splitlines() if line.strip()),
            "",
        )
        first = re.sub(r"^(?:#{1,6}\s+|[-*+]\s+)", "", first).strip()
        description = " ".join(first.split()).strip()
    if not description:
        description = f"Custom command {name}"
    if len(description) > MAX_COMMAND_DESCRIPTION_CHARS:
        description = (
            description[: MAX_COMMAND_DESCRIPTION_CHARS - 1].rstrip() + "…"
        )
    return description


def _load_root(
    root: Path,
    commands: dict[str, CustomCommand],
    diagnostics: list[str],
) -> None:
    if not root.is_dir():
        return
    for entry in sorted(root.iterdir(), key=lambda item: item.name):
        if (
            entry.name.startswith(".")
            or not entry.is_file()
            or entry.suffix.lower() != ".md"
        ):
            continue
        name = entry.stem
        if (
            not name
            or len(name) > MAX_COMMAND_NAME_CHARS
            or not _COMMAND_NAME_PATTERN.fullmatch(name)
        ):
            diagnostics.append(
                f"{entry}: invalid command name (use lowercase letters, "
                "digits, and hyphens)")
            continue
        if name in RESERVED_COMMAND_NAMES:
            diagnostics.append(
                f"{entry}: command name '{name}' is reserved by Ling"
            )
            continue
        try:
            data = entry.read_bytes()
            if len(data) > MAX_COMMAND_FILE_BYTES:
                diagnostics.append(
                    f"{entry}: command file exceeds "
                    f"{MAX_COMMAND_FILE_BYTES} bytes"
                )
                continue
            text = data.decode("utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            diagnostics.append(f"{entry}: unable to read command: {exc}")
            continue
        try:
            frontmatter, body = _parse_frontmatter(text)
        except ValueError as exc:
            diagnostics.append(f"{entry}: {exc}")
            continue
        body = body.strip()
        if not body:
            diagnostics.append(f"{entry}: command body must not be empty")
            continue
        description = _normalize_description(
            frontmatter.get("description", ""),
            body,
            name,
        )
        argument_hint = _normalize_argument_hint(
            frontmatter.get("argument-hint", "")
        )
        commands[name] = CustomCommand(
            name=name,
            description=description,
            body=body,
            path=entry.resolve(),
            argument_hint=argument_hint,
        )


def load_commands(
    workspace_root: str | Path,
    *,
    global_root: str | Path | None = None,
) -> CommandLoadResult:
    """Load global and workspace prompt commands (workspace wins on name)."""
    workspace_path = Path(workspace_root).expanduser().resolve()
    global_path = (
        Path(global_root).expanduser()
        if global_root is not None
        else global_commands_root()
    )
    diagnostics: list[str] = []
    commands: dict[str, CustomCommand] = {}
    roots: tuple[Path, ...] = (workspace_commands_root(workspace_path),)
    if global_path.is_dir():
        roots = (*roots, global_path)
        _load_root(global_path, commands, diagnostics)
    _load_root(workspace_commands_root(workspace_path), commands, diagnostics)
    return CommandLoadResult(
        commands=tuple(
            commands[name] for name in sorted(commands)
        ),
        diagnostics=tuple(diagnostics),
        roots=roots,
    )


def command_to_payload(
    command: CustomCommand,
    *,
    max_body_chars: int = MAX_COMMAND_BODY_CHARS,
) -> dict[str, Any]:
    body = command.body
    truncated = len(body) > max_body_chars
    if truncated:
        body = body[:max_body_chars] + "\n\n[truncated]"
    payload: dict[str, Any] = {
        "ok": True,
        "name": command.name,
        "description": command.description,
        "body": body,
        "command_path": str(command.path),
    }
    if truncated:
        payload["truncated"] = True
    if command.argument_hint:
        payload["argument_hint"] = command.argument_hint
    return payload


def format_custom_command(
    command: CustomCommand,
    args: str,
    *,
    max_body_chars: int = MAX_COMMAND_BODY_CHARS,
) -> str:
    body = command.body
    truncated = len(body) > max_body_chars
    if truncated:
        body = body[:max_body_chars] + "\n\n[truncated]"
    rendered, substituted = _substitute_skill_arguments(body, args)
    lines = [f"The user invoked custom command `{command.name}`."]
    if command.description:
        lines.append(f"Description: {command.description}")
    if not substituted:
        lines.extend(["", "User arguments:", args or "(none)"])
    lines.extend(["", "Command instructions:", rendered])
    if truncated:
        lines.extend(["", "[command body truncated]"])
    return "\n".join(lines)


def expand_custom_command(
    text: str,
    commands: Sequence[CustomCommand],
    *,
    reserved_names: Sequence[str] = tuple(RESERVED_COMMAND_NAMES),
    max_body_chars: int = MAX_COMMAND_BODY_CHARS,
) -> tuple[str, CustomCommand | None]:
    """Expand a leading ``/command-name args`` prompt command."""
    match = _SLASH_COMMAND.match(text)
    if not match:
        return text, None
    name = match.group(1) or ""
    args = (match.group(2) or "").strip()
    if name.lower() in reserved_names:
        return text, None
    target = next(
        (
            command
            for command in commands
            if command.name.lower() == name.lower()
        ),
        None,
    )
    if target is None:
        return text, None
    return (
        format_custom_command(
            target,
            args,
            max_body_chars=max_body_chars,
        ),
        target,
    )


__all__ = [
    "COMMANDS_DIRECTORY",
    "CommandLoadResult",
    "CustomCommand",
    "GLOBAL_COMMANDS_ROOT_ENV",
    "MAX_ARGUMENT_HINT_CHARS",
    "MAX_COMMAND_BODY_CHARS",
    "MAX_COMMAND_FILE_BYTES",
    "MAX_COMMAND_NAME_CHARS",
    "RESERVED_COMMAND_NAMES",
    "command_to_payload",
    "expand_custom_command",
    "format_custom_command",
    "global_commands_root",
    "load_commands",
    "workspace_commands_root",
]
