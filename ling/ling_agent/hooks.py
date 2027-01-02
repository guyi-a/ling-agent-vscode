"""Configurable workspace lifecycle hooks stored in ``.agents/hooks.json``.

Hooks are local, trusted commands keyed by lifecycle event. They receive a
JSON event payload on stdin and run with a timeout. Failures and timeouts are
isolated from the agent loop and logged after redaction. Workspace hook files
require an explicit local opt-in via ``.agents/settings.local.json``::

    {"hooks": {"enabled": true}}

or ``LING_WORKSPACE_HOOKS=1``. ``LING_HOOKS_ENABLED=0`` disables all hooks.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

from ling_ai.types import AssistantMessage, TextContent, UserMessage
from ling_core.hooks import PreToolUseDecision, StopDecision

from .command_process import run_command_process
from .local_settings import LocalSettingsStore
from .subprocess_env import CREDENTIAL_ENV_NAMES

HOOKS_RELATIVE_PATH = ".agents/hooks.json"
HOOKS_LOG_RELATIVE_PATH = ".agents/hooks.log"
WORKSPACE_HOOKS_ENV = "LING_WORKSPACE_HOOKS"
HOOKS_ENABLED_ENV = "LING_HOOKS_ENABLED"
DEFAULT_HOOK_TIMEOUT_SECONDS = 5.0
MAX_HOOK_TIMEOUT_SECONDS = 30.0
MAX_HOOKS_PER_EVENT = 32
MAX_HOOK_COMMAND_CHARS = 4096
MAX_HOOK_OUTPUT_CHARS = 16_000
MAX_HOOK_DETAIL_CHARS = 600
MAX_DENY_REASON_CHARS = 500
MAX_STOP_CONTINUATIONS = 1

HOOK_EVENTS = (
    "session_start",
    "user_prompt_submit",
    "pre_tool_use",
    "post_tool_use",
    "stop",
    "session_end",
)
_EVENT_ALIASES = {
    "sessionstart": "session_start",
    "userpromptsubmit": "user_prompt_submit",
    "pretooluse": "pre_tool_use",
    "posttooluse": "post_tool_use",
    "stop": "stop",
    "sessionend": "session_end",
}
_TOOL_EVENTS = frozenset({"pre_tool_use", "post_tool_use"})

_REDACTION_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(r"(?i)(authorization\s*[:=]\s*bearer\s+)[^\s\"']+"),
        r"\1[REDACTED]",
    ),
    (
        re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]{6,}"),
        r"\1[REDACTED]",
    ),
    (
        re.compile(r"\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b"),
        "[REDACTED]",
    ),
    (
        re.compile(r"\bgh[pousr]_[A-Za-z0-9]{10,}\b"),
        "[REDACTED]",
    ),
    (
        re.compile(
            r"(?i)\b(api[_-]?key|access[_-]?token|refresh[_-]?token|"
            r"password|passwd|secret|token)\s*([:=])\s*([^\s,;\"']+)"
        ),
        r"\1\2[REDACTED]",
    ),
    (
        re.compile(
            r"([a-z][a-z0-9+.-]*://[^/\s:@]+:)([^@\s/]+)(@)"
        ),
        r"\1[REDACTED]\3",
    ),
)


@dataclass(slots=True, frozen=True)
class HookCommand:
    event: str
    name: str
    command: str
    timeout_seconds: float
    source: str = "workspace"
    matcher: re.Pattern[str] | None = None


@dataclass(slots=True, frozen=True)
class HookDiagnostic:
    event: str
    hook: str
    source: str
    status: str
    message: str
    exit_code: int | None = None
    duration_ms: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "event": self.event,
            "hook": self.hook,
            "source": self.source,
            "status": self.status,
            "message": self.message,
            "exitCode": self.exit_code,
            "durationMs": self.duration_ms,
        }


@dataclass(slots=True, frozen=True)
class HookExecution:
    hook: HookCommand
    status: str
    exit_code: int | None
    stdout: str
    stderr: str
    timed_out: bool = False
    cancelled: bool = False
    error: str | None = None
    duration_ms: int = 0


def _secret_values(env: Mapping[str, str] | None = None) -> tuple[str, ...]:
    source = os.environ if env is None else env
    values: set[str] = set()
    for key, value in source.items():
        if not isinstance(value, str) or len(value.strip()) < 4:
            continue
        upper = key.upper()
        sensitive = key in CREDENTIAL_ENV_NAMES or any(
            marker in upper
            for marker in ("KEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "AUTH")
        )
        if not sensitive:
            continue
        if value.strip().lower() in ("1", "0", "true", "false", "yes", "no", "on", "off"):
            continue
        values.add(value)
    return tuple(sorted(values, key=len, reverse=True))


def redact_sensitive_text(
    text: str,
    *,
    env: Mapping[str, str] | None = None,
) -> str:
    """Remove credential-like values before writing logs or diagnostics."""
    result = str(text or "")
    for secret in _secret_values(env):
        result = result.replace(secret, "[REDACTED]")
    for pattern, replacement in _REDACTION_PATTERNS:
        result = pattern.sub(replacement, result)
    return result


def _canonical_event(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = re.sub(r"[^a-z]", "", value.lower())
    return _EVENT_ALIASES.get(normalized)


def _user_message_text(value: object) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, UserMessage):
        content = value.content
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            return "\n".join(
                block.text
                for block in content
                if isinstance(block, TextContent)
            )
    return str(value or "")


def _tool_output_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(
            block.text
            for block in value
            if isinstance(block, TextContent)
        )
    return str(value)


def _assistant_text(message: AssistantMessage) -> str:
    return "\n".join(
        block.text
        for block in message.content
        if isinstance(block, TextContent)
    )


def _parse_json_object(stdout: str) -> dict[str, Any] | None:
    text = (stdout or "").strip()
    if not text:
        return None
    candidates = [text]
    candidates.extend(
        line.strip()
        for line in reversed(text.splitlines())
        if line.strip()
    )
    for candidate in candidates:
        try:
            value = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict):
            return value
    return None


class ConfiguredHooks:
    """Load and run workspace command hooks for one CodingAgent."""

    def __init__(
        self,
        workspace_root: str | Path,
        *,
        local_settings: LocalSettingsStore | None = None,
        config_path: str | Path | None = None,
        log_path: str | Path | None = None,
        env: Mapping[str, str] | None = None,
    ) -> None:
        self.workspace_root = Path(workspace_root).expanduser().resolve()
        self.env = dict(os.environ if env is None else env)
        self.local_settings = local_settings or LocalSettingsStore(
            self.workspace_root
        )
        self.config_path = (
            Path(config_path).expanduser().resolve()
            if config_path is not None
            else self.workspace_root / HOOKS_RELATIVE_PATH
        )
        self.log_path = (
            Path(log_path).expanduser().resolve()
            if log_path is not None
            else self.workspace_root / HOOKS_LOG_RELATIVE_PATH
        )
        self.enabled = True
        self.hooks: dict[str, tuple[HookCommand, ...]] = {
            event: () for event in HOOK_EVENTS
        }
        self.diagnostics: list[HookDiagnostic] = []
        self._load()

    def _env_bool(self, name: str, default: bool) -> bool:
        raw = str(self.env.get(name, "")).strip().lower()
        if raw in ("1", "true", "yes", "on"):
            return True
        if raw in ("0", "false", "no", "off"):
            return False
        return default

    def _workspace_trusted(self) -> bool:
        raw = str(self.env.get(WORKSPACE_HOOKS_ENV, "")).strip().lower()
        if raw in ("1", "true", "yes", "on"):
            return True
        if raw in ("0", "false", "no", "off"):
            return False
        return self.local_settings.hooks_enabled()

    def _add_diagnostic(
        self,
        event: str,
        hook: str,
        source: str,
        status: str,
        message: str,
        *,
        exit_code: int | None = None,
        duration_ms: int = 0,
        log: bool = False,
    ) -> None:
        redacted = self._redact(message)
        diagnostic = HookDiagnostic(
            event=event,
            hook=hook,
            source=source,
            status=status,
            message=redacted,
            exit_code=exit_code,
            duration_ms=duration_ms,
        )
        self.diagnostics.append(diagnostic)
        if len(self.diagnostics) > 500:
            del self.diagnostics[:100]
        if log:
            self._append_log(diagnostic)

    def _redact(self, text: str) -> str:
        env = dict(os.environ)
        env.update(self.env)
        return redact_sensitive_text(text, env=env)

    def _detail(self, text: str) -> str:
        redacted = self._redact(text).strip()
        if len(redacted) > MAX_HOOK_DETAIL_CHARS:
            return redacted[: MAX_HOOK_DETAIL_CHARS - 1].rstrip() + "…"
        return redacted

    def _append_log(self, diagnostic: HookDiagnostic) -> None:
        entry = {
            "timestamp": int(time.time() * 1000),
            "event": diagnostic.event,
            "hook": diagnostic.hook,
            "source": diagnostic.source,
            "status": diagnostic.status,
            "exitCode": diagnostic.exit_code,
            "durationMs": diagnostic.duration_ms,
            "detail": diagnostic.message,
        }
        try:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            with self.log_path.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
        except OSError:
            pass

    def _load(self) -> None:
        self.enabled = self._env_bool(HOOKS_ENABLED_ENV, True)
        if not self.enabled:
            self._add_diagnostic(
                "config",
                "",
                "workspace",
                "disabled",
                f"hooks disabled by {HOOKS_ENABLED_ENV}",
            )
            return
        if not self.config_path.is_file():
            return
        if not self._workspace_trusted():
            self._add_diagnostic(
                "config",
                "",
                "workspace",
                "untrusted",
                "workspace hooks require .agents/settings.local.json "
                '{"hooks": {"enabled": true}} or LING_WORKSPACE_HOOKS=1',
            )
            return
        try:
            raw = json.loads(self.config_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            self._add_diagnostic(
                "config",
                "",
                "workspace",
                "config_error",
                f"unable to read {HOOKS_RELATIVE_PATH}: {exc}",
            )
            return
        if not isinstance(raw, dict):
            self._add_diagnostic(
                "config",
                "",
                "workspace",
                "config_error",
                "hooks config must be a JSON object",
            )
            return
        if raw.get("enabled") is False:
            self._add_diagnostic(
                "config",
                "",
                "workspace",
                "disabled",
                "hooks disabled by .agents/hooks.json",
            )
            return

        default_timeout = raw.get(
            "default_timeout_seconds",
            DEFAULT_HOOK_TIMEOUT_SECONDS,
        )
        if (
            isinstance(default_timeout, bool)
            or not isinstance(default_timeout, (int, float))
            or default_timeout <= 0
        ):
            self._add_diagnostic(
                "config",
                "",
                "workspace",
                "config_error",
                "invalid default_timeout_seconds; using default",
            )
            default_timeout = DEFAULT_HOOK_TIMEOUT_SECONDS
        default_timeout = min(float(default_timeout), MAX_HOOK_TIMEOUT_SECONDS)

        raw_hooks = raw.get("hooks")
        if raw_hooks is None:
            return
        if not isinstance(raw_hooks, dict):
            self._add_diagnostic(
                "config",
                "",
                "workspace",
                "config_error",
                "hooks must be an object keyed by event name",
            )
            return

        for raw_event, entries in raw_hooks.items():
            event = _canonical_event(raw_event)
            if event is None:
                self._add_diagnostic(
                    "config",
                    str(raw_event),
                    "workspace",
                    "config_error",
                    f"unknown hook event: {raw_event!r}",
                )
                continue
            if not isinstance(entries, list):
                self._add_diagnostic(
                    "config",
                    event,
                    "workspace",
                    "config_error",
                    f"hooks.{event} must be a list",
                )
                continue
            existing = list(self.hooks.get(event, ()))
            added = 0
            for index, entry in enumerate(entries):
                if added >= MAX_HOOKS_PER_EVENT:
                    self._add_diagnostic(
                        "config",
                        event,
                        "workspace",
                        "config_error",
                        f"too many hooks for {event}; limit is {MAX_HOOKS_PER_EVENT}",
                    )
                    break
                if not isinstance(entry, dict):
                    self._add_diagnostic(
                        "config",
                        f"{event}-{index + 1}",
                        "workspace",
                        "config_error",
                        "hook entry must be an object",
                    )
                    continue
                if entry.get("enabled", True) is False:
                    continue
                command = entry.get("command")
                if (
                    not isinstance(command, str)
                    or not command.strip()
                    or len(command) > MAX_HOOK_COMMAND_CHARS
                ):
                    self._add_diagnostic(
                        "config",
                        f"{event}-{index + 1}",
                        "workspace",
                        "config_error",
                        "hook command must be a non-empty string "
                        f"of at most {MAX_HOOK_COMMAND_CHARS} characters",
                    )
                    continue
                name = entry.get("name")
                if not isinstance(name, str) or not name.strip():
                    name = f"{event}-{index + 1}"
                name = name.strip()[:64]
                timeout = entry.get("timeout_seconds", default_timeout)
                if (
                    isinstance(timeout, bool)
                    or not isinstance(timeout, (int, float))
                    or timeout <= 0
                ):
                    self._add_diagnostic(
                        "config",
                        name,
                        "workspace",
                        "config_error",
                        "invalid timeout_seconds; using default",
                    )
                    timeout = default_timeout
                timeout = min(float(timeout), MAX_HOOK_TIMEOUT_SECONDS)
                matcher: re.Pattern[str] | None = None
                raw_matcher = entry.get("matcher")
                if raw_matcher is not None:
                    if event not in _TOOL_EVENTS:
                        self._add_diagnostic(
                            "config",
                            name,
                            "workspace",
                            "config_error",
                            "matcher is only supported for tool events; ignored",
                        )
                    elif (
                        not isinstance(raw_matcher, str)
                        or not raw_matcher.strip()
                    ):
                        self._add_diagnostic(
                            "config",
                            name,
                            "workspace",
                            "config_error",
                            "matcher must be a non-empty regex string",
                        )
                        continue
                    else:
                        try:
                            matcher = re.compile(raw_matcher)
                        except re.error as exc:
                            self._add_diagnostic(
                                "config",
                                name,
                                "workspace",
                                "config_error",
                                f"invalid matcher regex: {exc}",
                            )
                            continue
                existing.append(
                    HookCommand(
                        event=event,
                        name=name,
                        command=command.strip(),
                        timeout_seconds=timeout,
                        source="workspace",
                        matcher=matcher,
                    )
                )
                added += 1
            self.hooks[event] = tuple(existing)

    async def _run_event_hooks(
        self,
        event: str,
        session_id: str,
        payload: dict[str, Any],
        cancel_event: asyncio.Event | None = None,
    ) -> list[HookExecution]:
        if not self.enabled:
            return []
        executions: list[HookExecution] = []
        for hook in self.hooks.get(event, ()):
            if hook.matcher is not None and event in _TOOL_EVENTS:
                tool_name = str(payload.get("toolName", ""))
                if not hook.matcher.search(tool_name):
                    continue
            data = {
                "event": event,
                "sessionId": session_id,
                "workspaceRoot": str(self.workspace_root),
                "cwd": str(self.workspace_root),
                "hook": hook.name,
                "source": hook.source,
                **payload,
            }
            stdin_text = json.dumps(data, ensure_ascii=False, default=str)
            started = time.monotonic()
            result = None
            error_text: str | None = None
            try:
                result = await run_command_process(
                    hook.command,
                    cwd=str(self.workspace_root),
                    timeout_seconds=hook.timeout_seconds,
                    max_output_chars=MAX_HOOK_OUTPUT_CHARS,
                    cancel_event=cancel_event,
                    stdin_data=stdin_text,
                )
            except Exception as exc:
                error_text = f"{type(exc).__name__}: {exc}"
            duration_ms = int((time.monotonic() - started) * 1000)
            if result is None:
                execution = HookExecution(
                    hook=hook,
                    status="error",
                    exit_code=None,
                    stdout="",
                    stderr="",
                    error=error_text,
                    duration_ms=duration_ms,
                )
                self._add_diagnostic(
                    event,
                    hook.name,
                    hook.source,
                    "error",
                    self._detail(error_text or "hook failed"),
                    duration_ms=duration_ms,
                    log=True,
                )
            elif result.timed_out:
                execution = HookExecution(
                    hook=hook,
                    status="timeout",
                    exit_code=result.exit_code,
                    stdout=result.stdout,
                    stderr=result.stderr,
                    timed_out=True,
                    duration_ms=duration_ms,
                )
                self._add_diagnostic(
                    event,
                    hook.name,
                    hook.source,
                    "timeout",
                    f"hook timed out after {hook.timeout_seconds:g}s",
                    exit_code=result.exit_code,
                    duration_ms=duration_ms,
                    log=True,
                )
            elif result.cancelled:
                execution = HookExecution(
                    hook=hook,
                    status="cancelled",
                    exit_code=result.exit_code,
                    stdout=result.stdout,
                    stderr=result.stderr,
                    cancelled=True,
                    duration_ms=duration_ms,
                )
                self._add_diagnostic(
                    event,
                    hook.name,
                    hook.source,
                    "cancelled",
                    "hook cancelled",
                    exit_code=result.exit_code,
                    duration_ms=duration_ms,
                    log=True,
                )
            elif result.exit_code != 0:
                detail = (
                    result.stderr.strip()
                    or result.stdout.strip()
                    or f"exit code {result.exit_code}"
                )
                execution = HookExecution(
                    hook=hook,
                    status="error",
                    exit_code=result.exit_code,
                    stdout=result.stdout,
                    stderr=result.stderr,
                    error=detail,
                    duration_ms=duration_ms,
                )
                self._add_diagnostic(
                    event,
                    hook.name,
                    hook.source,
                    "error",
                    self._detail(detail),
                    exit_code=result.exit_code,
                    duration_ms=duration_ms,
                    log=True,
                )
            else:
                execution = HookExecution(
                    hook=hook,
                    status="ok",
                    exit_code=0,
                    stdout=result.stdout,
                    stderr=result.stderr,
                    duration_ms=duration_ms,
                )
                self._add_diagnostic(
                    event,
                    hook.name,
                    hook.source,
                    "ok",
                    "",
                    exit_code=0,
                    duration_ms=duration_ms,
                    log=True,
                )
            executions.append(execution)
        return executions

    def _safe_reason(self, text: str, fallback: str) -> str:
        reason = self._redact(text).strip() or fallback
        if len(reason) > MAX_DENY_REASON_CHARS:
            reason = reason[: MAX_DENY_REASON_CHARS - 1].rstrip() + "…"
        return reason

    async def session_start(
        self,
        *,
        session_id: str,
        surface: str = "",
        cancel_event: asyncio.Event | None = None,
    ) -> None:
        await self._run_event_hooks(
            "session_start",
            session_id,
            {"surface": surface},
            cancel_event,
        )

    async def session_end(
        self,
        *,
        session_id: str,
        reason: str = "close",
        cancel_event: asyncio.Event | None = None,
    ) -> None:
        await self._run_event_hooks(
            "session_end",
            session_id,
            {"reason": reason},
            cancel_event,
        )

    async def user_prompt_submit(
        self,
        *,
        session_id: str,
        prompt: str | UserMessage,
        cancel_event: asyncio.Event | None = None,
    ) -> None:
        await self._run_event_hooks(
            "user_prompt_submit",
            session_id,
            {"prompt": _user_message_text(prompt)},
            cancel_event,
        )

    async def pre_tool_use(
        self,
        *,
        session_id: str,
        call: Any,
        cancel_event: asyncio.Event | None = None,
    ) -> PreToolUseDecision | None:
        payload = {
            "toolName": call.name,
            "toolInput": call.arguments,
            "callId": call.id,
        }
        executions = await self._run_event_hooks(
            "pre_tool_use",
            session_id,
            payload,
            cancel_event,
        )
        for execution in executions:
            if execution.timed_out or execution.cancelled:
                continue
            if execution.exit_code == 2:
                raw_reason = execution.stderr.strip() or execution.stdout.strip()
                return PreToolUseDecision(
                    allowed=False,
                    reason=self._safe_reason(
                        raw_reason,
                        f"Blocked by hook {execution.hook.name}",
                    ),
                )
            if execution.status != "ok":
                continue
            data = _parse_json_object(execution.stdout)
            if data is None:
                continue
            if data.get("decision") == "deny" or data.get("allowed") is False:
                reason = data.get("reason")
                return PreToolUseDecision(
                    allowed=False,
                    reason=self._safe_reason(
                        str(reason) if reason is not None else "",
                        f"Blocked by hook {execution.hook.name}",
                    ),
                )
        return None

    async def post_tool_use(
        self,
        *,
        session_id: str,
        call: Any,
        output: object,
        is_error: bool = False,
        cancel_event: asyncio.Event | None = None,
    ) -> None:
        await self._run_event_hooks(
            "post_tool_use",
            session_id,
            {
                "toolName": call.name,
                "toolInput": call.arguments,
                "callId": call.id,
                "output": _tool_output_text(output),
                "isError": bool(is_error),
            },
            cancel_event,
        )

    async def stop(
        self,
        *,
        session_id: str,
        message: AssistantMessage,
        steps: int,
        continuation_count: int = 0,
        cancel_event: asyncio.Event | None = None,
    ) -> StopDecision | None:
        executions = await self._run_event_hooks(
            "stop",
            session_id,
            {
                "message": _assistant_text(message),
                "steps": steps,
                "stopReason": getattr(message, "stop_reason", None),
            },
            cancel_event,
        )
        if continuation_count >= MAX_STOP_CONTINUATIONS:
            return None
        for execution in executions:
            if execution.status != "ok":
                continue
            data = _parse_json_object(execution.stdout)
            if data is None:
                continue
            value = data.get("continue")
            if not isinstance(value, str):
                value = data.get("continue_prompt")
            if isinstance(value, str) and value.strip():
                return StopDecision(continue_prompt=value.strip())
        return None


__all__ = [
    "ConfiguredHooks",
    "DEFAULT_HOOK_TIMEOUT_SECONDS",
    "HOOKS_ENABLED_ENV",
    "HOOK_EVENTS",
    "HOOKS_LOG_RELATIVE_PATH",
    "HOOKS_RELATIVE_PATH",
    "HookCommand",
    "HookDiagnostic",
    "HookExecution",
    "MAX_HOOK_TIMEOUT_SECONDS",
    "MAX_STOP_CONTINUATIONS",
    "WORKSPACE_HOOKS_ENV",
    "redact_sensitive_text",
]
