"""Project-local approval preferences stored in ``.agents``."""

from __future__ import annotations

import json
import os
import re
import shlex
from pathlib import Path
from typing import Any

SETTINGS_RELATIVE_PATH = ".agents/settings.local.json"
_UNSAFE_UNQUOTED = frozenset("$`<>()\r\n")
_MAX_COMPOUND_RULES = 5
_MAX_RULE_CHARS = 4096


class LocalSettingsError(RuntimeError):
    pass


class LocalSettingsStore:
    """Read and update per-workspace command allow rules."""

    def __init__(self, workspace_root: str | Path) -> None:
        self.path = (
            Path(workspace_root).expanduser().resolve()
            / SETTINGS_RELATIVE_PATH
        )

    def allows_command(self, command: str) -> bool:
        text = command.strip()
        if not text:
            return False
        patterns = self._allow_commands()
        if not patterns:
            return False
        if any(not _is_prefix_rule(pattern) and pattern == text for pattern in patterns):
            return True
        segments = split_compound_command(text)
        if segments is None:
            return False
        for segment in segments:
            if _has_unsafe_segment(segment):
                return False
            if not any(_matches_command(segment, pattern) for pattern in patterns):
                return False
        return True

    def allow_commands(self, patterns: list[str]) -> None:
        normalized: list[str] = []
        for pattern in patterns:
            value = pattern.strip()
            if (
                not value
                or len(value) > _MAX_RULE_CHARS
                or "\x00" in value
            ):
                raise ValueError("Invalid command allow pattern")
            if value not in normalized:
                normalized.append(value)
        if not normalized:
            return
        document = self._read_document()
        permissions = document.get("permissions")
        if not isinstance(permissions, dict):
            permissions = {}
            document["permissions"] = permissions
        commands = permissions.get("allowCommands")
        if not isinstance(commands, list):
            commands = []
        for value in normalized:
            if value not in commands:
                commands.append(value)
        permissions["allowCommands"] = commands
        self._write_document(document)

    def allow_command(self, pattern: str) -> None:
        self.allow_commands([pattern])

    def mcp_workspace_config_enabled(self) -> bool:
        """Whether this trusted local workspace opted into .agents/mcp.json."""
        document = self._read_document()
        mcp = document.get("mcp")
        return isinstance(mcp, dict) and mcp.get("workspaceConfig") is True

    def hooks_enabled(self) -> bool:
        """Whether this trusted local workspace opted into .agents/hooks.json."""
        document = self._read_document()
        hooks = document.get("hooks")
        return isinstance(hooks, dict) and hooks.get("enabled") is True

    def _allow_commands(self) -> list[str]:
        document = self._read_document()
        permissions = document.get("permissions")
        if not isinstance(permissions, dict):
            return []
        commands = permissions.get("allowCommands")
        if not isinstance(commands, list):
            return []
        return [
            value.strip()
            for value in commands
            if isinstance(value, str) and value.strip()
        ]

    def _read_document(self) -> dict[str, Any]:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            return {}
        return raw if isinstance(raw, dict) else {}

    def _write_document(self, document: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_name(
            f"{self.path.name}.tmp-{os.getpid()}"
        )
        temporary.write_text(
            json.dumps(document, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        os.replace(temporary, self.path)


def command_allow_patterns(command: str) -> list[str] | None:
    """Build allow rules for a command.

    Compound commands become one prefix rule per simple subcommand. Commands
    that cannot be represented safely fall back to one exact-command rule so
    the approval UI can always remember them.
    """
    text = command.strip()
    if not text:
        return None
    segments = split_compound_command(text)
    if (
        segments is None
        or len(segments) > _MAX_COMPOUND_RULES
        or any(_has_unsafe_segment(segment) for segment in segments)
    ):
        return [text]
    patterns: list[str] = []
    for segment in segments:
        pattern = _segment_prefix_pattern(segment)
        if pattern is None:
            return [text]
        if pattern not in patterns:
            patterns.append(pattern)
    return patterns or None


def command_allow_pattern(command: str) -> str | None:
    """Return one rule for a single command, or ``None`` for compounds."""
    patterns = command_allow_patterns(command)
    if patterns is None or len(patterns) != 1:
        return None
    return patterns[0]


def split_compound_command(command: str) -> list[str] | None:
    """Split a command on shell separators while respecting quotes."""
    text = command.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return None
    segments: list[str] = []
    current: list[str] = []
    quote: str | None = None
    index = 0
    while index < len(text):
        char = text[index]
        if quote is not None:
            current.append(char)
            if (
                quote == '"'
                and char == "`"
                and index + 1 < len(text)
            ):
                current.append(text[index + 1])
                index += 2
                continue
            if char == quote:
                quote = None
            index += 1
            continue
        if char in ("'", '"'):
            quote = char
            current.append(char)
            index += 1
            continue
        pair = text[index : index + 2]
        if pair in ("&&", "||", "|&"):
            segments.append("".join(current).strip())
            current = []
            index += 2
            continue
        if char in (";", "|", "&", "\n"):
            segments.append("".join(current).strip())
            current = []
            index += 1
            continue
        current.append(char)
        index += 1
    if quote is not None:
        return None
    segments.append("".join(current).strip())
    if not segments or any(not segment for segment in segments):
        return None
    return segments


def _has_unsafe_segment(segment: str) -> bool:
    quote: str | None = None
    for char in segment:
        if quote is not None:
            if quote == '"' and char in ("$", "`"):
                return True
            if char == quote:
                quote = None
            continue
        if char in ("'", '"'):
            quote = char
            continue
        if char in _UNSAFE_UNQUOTED:
            return True
    return quote is not None


def _is_prefix_rule(pattern: str) -> bool:
    value = pattern.strip()
    return value == "*" or value.endswith(":*") or value.endswith(" *")


def _prefix_text(pattern: str) -> str | None:
    value = pattern.strip()
    if value == "*":
        return "*"
    if value.endswith(":*"):
        return value[:-2].rstrip()
    if value.endswith(" *"):
        return value[:-2].rstrip()
    return None


def _split_tokens(text: str) -> list[str] | None:
    try:
        raw_tokens = shlex.split(text, posix=False)
    except ValueError:
        return None
    tokens: list[str] = []
    for raw in raw_tokens:
        token = raw.strip()
        if (
            len(token) >= 2
            and token[0] == token[-1]
            and token[0] in ("'", '"')
        ):
            token = token[1:-1]
        if token:
            tokens.append(token)
    return tokens


def _segment_prefix_pattern(segment: str) -> str | None:
    tokens = _split_tokens(segment)
    if not tokens or "=" in tokens[0]:
        return None
    prefix = [tokens[0]]
    if len(tokens) >= 2 and not tokens[1].startswith("-"):
        prefix.append(tokens[1])
    quoted: list[str] = []
    for token in prefix:
        if '"' in token or "'" in token:
            return None
        if any(char.isspace() for char in token):
            quoted.append(f'"{token}"')
        else:
            quoted.append(token)
    pattern = f"{' '.join(quoted)}:*"
    if len(pattern) > 512:
        return None
    return pattern


def _matches_prefix(command: str, prefix: str) -> bool:
    if not prefix:
        return False
    text = command.strip()
    if text == prefix:
        return True
    command_tokens = _split_tokens(text)
    if command_tokens is None:
        return False
    if command_tokens and command_tokens[0] == prefix:
        return True
    prefix_tokens = _split_tokens(prefix)
    if not prefix_tokens or len(command_tokens) < len(prefix_tokens):
        return False
    return command_tokens[: len(prefix_tokens)] == prefix_tokens


def _matches_command(command: str, pattern: str) -> bool:
    value = pattern.strip()
    if not value:
        return False
    prefix = _prefix_text(value)
    if prefix is not None:
        if prefix == "*":
            return True
        return _matches_prefix(command, prefix)
    return command.strip() == value


__all__ = [
    "LocalSettingsError",
    "LocalSettingsStore",
    "SETTINGS_RELATIVE_PATH",
    "command_allow_pattern",
    "command_allow_patterns",
    "split_compound_command",
]
