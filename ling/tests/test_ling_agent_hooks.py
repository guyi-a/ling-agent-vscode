"""Tests for configurable .agents lifecycle hooks."""

from __future__ import annotations

import asyncio
import json
import os
import shlex
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

from ling_ai.events import DoneEvent, StartEvent
from ling_ai.stream import AssistantMessageEventStream
from ling_ai.types import (
    AssistantContent,
    AssistantMessage,
    Context,
    Model,
    TextContent,
    ToolCall,
    Usage,
)
from ling_agent import (
    ApprovalDecision,
    ApprovalRequest,
    CodingAgent,
)
from ling_agent.hooks import (
    ConfiguredHooks,
    HOOKS_LOG_RELATIVE_PATH,
    HOOKS_RELATIVE_PATH,
    WORKSPACE_HOOKS_ENV,
    redact_sensitive_text,
)
from ling_rpc.sessions import SessionService

MODEL = Model(
    id="test-model",
    provider="test",
    api="openai-completions",
)

HOOK_SCRIPT = r'''
import json
import sys
import time

mode = sys.argv[1]
output = sys.argv[2] if len(sys.argv) > 2 else ""
raw = sys.stdin.read()
data = json.loads(raw) if raw.strip() else {}
if output:
    with open(output, "a", encoding="utf-8") as handle:
        handle.write(json.dumps({
            "event": data.get("event"),
            "hook": data.get("hook"),
            "toolName": data.get("toolName"),
            "toolInput": data.get("toolInput"),
            "prompt": data.get("prompt"),
            "surface": data.get("surface"),
            "reason": data.get("reason"),
            "output": data.get("output"),
            "isError": data.get("isError"),
            "steps": data.get("steps"),
        }, ensure_ascii=False) + "\n")
if mode == "deny":
    print(json.dumps({"decision": "deny", "reason": "blocked by hook"}))
elif mode == "exit2":
    print("exit2 block", file=sys.stderr)
    raise SystemExit(2)
elif mode == "fail":
    print("api_key=sk-supersecret123456", file=sys.stderr)
    raise SystemExit(3)
elif mode == "slow":
    time.sleep(2)
elif mode == "continue":
    print(json.dumps({"continue": "finish the task"}))
'''


def _quote(value: str | Path) -> str:
    if os.name == "nt":
        return subprocess.list2cmdline([str(value)])
    return shlex.quote(str(value))


def _hook_command(script: Path, mode: str, output: Path | None = None) -> str:
    args = [sys.executable, str(script), mode]
    if output is not None:
        args.append(str(output))
    if os.name == "nt":
        return subprocess.list2cmdline(args)
    return " ".join(shlex.quote(value) for value in args)


def _write_script(root: Path) -> Path:
    script = root / "hook_script.py"
    script.write_text(HOOK_SCRIPT, encoding="utf-8")
    return script


def _write_hooks(
    root: Path,
    hooks: dict[str, list[dict[str, object]]],
    *,
    enabled: bool = True,
    default_timeout: float = 5.0,
) -> Path:
    path = root / HOOKS_RELATIVE_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {
                "version": 1,
                "enabled": enabled,
                "default_timeout_seconds": default_timeout,
                "hooks": hooks,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return path


def _trust(root: Path, enabled: bool = True) -> None:
    path = root / ".agents" / "settings.local.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"hooks": {"enabled": enabled}}),
        encoding="utf-8",
    )


def _read_events(path: Path) -> list[dict[str, object]]:
    if not path.is_file():
        return []
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


class ScriptedStreams:
    def __init__(self, messages: list[AssistantMessage]) -> None:
        self.messages = list(messages)

    def __call__(
        self,
        model: Model,
        context: Context,
        options: object,
    ) -> AssistantMessageEventStream:
        message = self.messages.pop(0)
        stream = AssistantMessageEventStream()
        stream.push(StartEvent(partial=message))
        stream.push(DoneEvent(reason=message.stop_reason, message=message))
        stream.end()
        return stream


def _assistant(
    content: list[AssistantContent],
    *,
    stop_reason: str = "stop",
) -> AssistantMessage:
    return AssistantMessage(
        content=content,
        provider=MODEL.provider,
        model=MODEL.id,
        usage=Usage(),
        stop_reason=stop_reason,
        timestamp=1,
    )


class RecordingApprovals:
    def __init__(self) -> None:
        self.requests: list[ApprovalRequest] = []

    async def request(self, request: ApprovalRequest) -> ApprovalDecision:
        self.requests.append(request)
        return ApprovalDecision.ALLOW_ONCE


def test_hook_config_trust_disable_and_workspace_opt_in() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        script = _write_script(root)
        events = root / "events.jsonl"
        _write_hooks(
            root,
            {
                "session_start": [
                    {
                        "name": "record",
                        "command": _hook_command(script, "record", events),
                    }
                ]
            },
        )

        untrusted = ConfiguredHooks(root)
        asyncio.run(untrusted.session_start(session_id="s1", surface="orca"))
        assert _read_events(events) == []
        assert untrusted.hooks["session_start"] == ()
        assert any(item.status == "untrusted" for item in untrusted.diagnostics)

        _trust(root, True)
        trusted = ConfiguredHooks(root)
        asyncio.run(trusted.session_start(session_id="s1", surface="orca"))
        recorded = _read_events(events)
        assert len(recorded) == 1
        assert recorded[0]["event"] == "session_start"
        assert recorded[0]["surface"] == "orca"
        assert recorded[0]["hook"] == "record"

        events.unlink()
        env_trusted = ConfiguredHooks(root, env={WORKSPACE_HOOKS_ENV: "1"})
        asyncio.run(env_trusted.session_start(session_id="s2"))
        assert len(_read_events(events)) == 1

        _write_hooks(
            root,
            {
                "session_start": [
                    {
                        "name": "record",
                        "command": _hook_command(script, "record", events),
                    }
                ]
            },
            enabled=False,
        )
        disabled_config = ConfiguredHooks(root)
        asyncio.run(disabled_config.session_start(session_id="s3"))
        assert len(_read_events(events)) == 1
        assert any(item.status == "disabled" for item in disabled_config.diagnostics)

        _write_hooks(
            root,
            {
                "session_start": [
                    {
                        "name": "record",
                        "command": _hook_command(script, "record", events),
                    }
                ]
            },
        )
        disabled_env = ConfiguredHooks(root, env={"LING_HOOKS_ENABLED": "0"})
        asyncio.run(disabled_env.session_start(session_id="s4"))
        assert len(_read_events(events)) == 1
        assert not disabled_env.enabled


def test_hook_order_timeout_isolation_and_redacted_logs() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        script = _write_script(root)
        events = root / "events.jsonl"
        _trust(root)
        _write_hooks(
            root,
            {
                "pre_tool_use": [
                    {
                        "name": "first",
                        "command": _hook_command(script, "record", events),
                    },
                    {
                        "name": "fail",
                        "command": _hook_command(script, "fail", events),
                        "timeout_seconds": 1,
                    },
                    {
                        "name": "slow",
                        "command": _hook_command(script, "slow", events),
                        "timeout_seconds": 0.2,
                    },
                    {
                        "name": "second",
                        "command": _hook_command(script, "record", events),
                    },
                ]
            },
        )
        manager = ConfiguredHooks(root)
        started = time.monotonic()
        decision = asyncio.run(
            manager.pre_tool_use(
                session_id="s1",
                call=ToolCall(
                    id="call-1",
                    name="read_file",
                    arguments={"path": "README.md"},
                ),
            )
        )
        elapsed = time.monotonic() - started

        assert decision is None
        assert elapsed < 1.5
        assert [item["hook"] for item in _read_events(events)] == [
            "first",
            "fail",
            "slow",
            "second",
        ]
        statuses = {
            item.hook: item.status
            for item in manager.diagnostics
            if item.event == "pre_tool_use"
        }
        assert statuses == {
            "first": "ok",
            "fail": "error",
            "slow": "timeout",
            "second": "ok",
        }
        log_text = (root / HOOKS_LOG_RELATIVE_PATH).read_text(encoding="utf-8")
        assert "sk-supersecret123456" not in log_text
        assert "api_key=[REDACTED]" in log_text
        assert "timeout" in log_text


def test_redact_sensitive_text_masks_common_credentials() -> None:
    text = redact_sensitive_text(
        "Authorization: Bearer abcdefghijklmnop "
        "api_key=plain-secret-value "
        "sk-1234567890abcdef "
        "https://user:pass@example.com/path "
        "ops-token-value",
        env={"OPS_TOKEN": "ops-token-value"},
    )
    assert "abcdefghijklmnop" not in text
    assert "plain-secret-value" not in text
    assert "sk-1234567890abcdef" not in text
    assert "user:pass@" not in text
    assert "ops-token-value" not in text
    assert "[REDACTED]" in text


def test_pre_tool_use_decisions_and_matcher() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        script = _write_script(root)
        events = root / "events.jsonl"
        _trust(root)
        _write_hooks(
            root,
            {
                "pre_tool_use": [
                    {
                        "name": "deny-json",
                        "matcher": "write_file|edit_file",
                        "command": _hook_command(script, "deny", events),
                    },
                    {
                        "name": "deny-exit2",
                        "matcher": "run_command",
                        "command": _hook_command(script, "exit2", events),
                    },
                ]
            },
        )
        manager = ConfiguredHooks(root)
        denied = asyncio.run(
            manager.pre_tool_use(
                session_id="s1",
                call=ToolCall(
                    id="call-1",
                    name="write_file",
                    arguments={"path": "x.txt", "content": "x"},
                ),
            )
        )
        assert denied is not None and not denied.allowed
        assert denied.reason == "blocked by hook"
        exit2 = asyncio.run(
            manager.pre_tool_use(
                session_id="s1",
                call=ToolCall(
                    id="call-2",
                    name="run_command",
                    arguments={"command": "echo hi", "description": "hi"},
                ),
            )
        )
        assert exit2 is not None and not exit2.allowed
        assert "exit2 block" in (exit2.reason or "")
        allowed = asyncio.run(
            manager.pre_tool_use(
                session_id="s1",
                call=ToolCall(
                    id="call-3",
                    name="read_file",
                    arguments={"path": "x.txt"},
                ),
            )
        )
        assert allowed is None
        assert [item["hook"] for item in _read_events(events)] == [
            "deny-json",
            "deny-exit2",
        ]


def test_hook_events_payloads_and_stop_continuation() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        script = _write_script(root)
        events = root / "events.jsonl"
        _trust(root)
        _write_hooks(
            root,
            {
                "user_prompt_submit": [
                    {
                        "name": "prompt",
                        "command": _hook_command(script, "record", events),
                    }
                ],
                "post_tool_use": [
                    {
                        "name": "post",
                        "command": _hook_command(script, "record", events),
                    }
                ],
                "stop": [
                    {
                        "name": "continue",
                        "command": _hook_command(script, "continue", events),
                    }
                ],
                "session_end": [
                    {
                        "name": "end",
                        "command": _hook_command(script, "record", events),
                    }
                ],
            },
        )
        manager = ConfiguredHooks(root)
        asyncio.run(
            manager.user_prompt_submit(session_id="s1", prompt="hello")
        )
        asyncio.run(
            manager.post_tool_use(
                session_id="s1",
                call=ToolCall(
                    id="call-1",
                    name="read_file",
                    arguments={"path": "a.txt"},
                ),
                output="contents",
                is_error=False,
            )
        )
        decision = asyncio.run(
            manager.stop(
                session_id="s1",
                message=_assistant([TextContent("done")]),
                steps=2,
                continuation_count=0,
            )
        )
        assert decision is not None
        assert decision.continue_prompt == "finish the task"
        capped = asyncio.run(
            manager.stop(
                session_id="s1",
                message=_assistant([TextContent("done")]),
                steps=2,
                continuation_count=1,
            )
        )
        assert capped is None
        asyncio.run(manager.session_end(session_id="s1", reason="done"))

        recorded = _read_events(events)
        assert [item["event"] for item in recorded] == [
            "user_prompt_submit",
            "post_tool_use",
            "stop",
            "stop",
            "session_end",
        ]
        assert recorded[0]["prompt"] == "hello"
        assert recorded[1]["toolName"] == "read_file"
        assert recorded[1]["output"] == "contents"
        assert recorded[2]["hook"] == "continue"
        assert recorded[4]["reason"] == "done"


def test_coding_agent_hook_lifecycle_and_denial() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "workspace"
        root.mkdir()
        state = Path(temp) / "state"
        script = _write_script(root)
        events = root / "events.jsonl"
        _trust(root)
        _write_hooks(
            root,
            {
                "session_start": [
                    {
                        "name": "start",
                        "command": _hook_command(script, "record", events),
                    }
                ],
                "user_prompt_submit": [
                    {
                        "name": "prompt",
                        "command": _hook_command(script, "record", events),
                    }
                ],
                "pre_tool_use": [
                    {
                        "name": "pre",
                        "command": _hook_command(script, "record", events),
                    }
                ],
                "post_tool_use": [
                    {
                        "name": "post",
                        "command": _hook_command(script, "record", events),
                    }
                ],
                "stop": [
                    {
                        "name": "stop",
                        "command": _hook_command(script, "record", events),
                    }
                ],
                "session_end": [
                    {
                        "name": "end",
                        "command": _hook_command(script, "record", events),
                    }
                ],
            },
        )
        (root / "README.md").write_text("hello\n", encoding="utf-8")

        async def scenario() -> None:
            coding = CodingAgent(
                model=MODEL,
                stream_fn=ScriptedStreams(
                    [
                        _assistant(
                            [
                                ToolCall(
                                    id="read-1",
                                    name="read_file",
                                    arguments={"path": "README.md"},
                                )
                            ],
                            stop_reason="tool_use",
                        ),
                        _assistant([TextContent("done")]),
                    ]
                ),
                workspace_root=root,
                storage_root=state,
            )
            try:
                await coding.prompt("read README")
            finally:
                await coding.close()

        asyncio.run(scenario())
        recorded = _read_events(events)
        assert [item["event"] for item in recorded] == [
            "session_start",
            "user_prompt_submit",
            "pre_tool_use",
            "post_tool_use",
            "stop",
            "session_end",
        ]
        assert recorded[1]["prompt"] == "read README"
        assert recorded[2]["toolName"] == "read_file"
        assert recorded[3]["toolName"] == "read_file"

    # Denied pre_tool_use stops before approval and does not write the file.
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "workspace"
        root.mkdir()
        state = Path(temp) / "state"
        script = _write_script(root)
        events = root / "events.jsonl"
        _trust(root)
        _write_hooks(
            root,
            {
                "pre_tool_use": [
                    {
                        "name": "deny",
                        "matcher": "write_file",
                        "command": _hook_command(script, "deny", events),
                    }
                ]
            },
        )
        approvals = RecordingApprovals()

        async def denied_scenario() -> AssistantMessage:
            coding = CodingAgent(
                model=MODEL,
                stream_fn=ScriptedStreams(
                    [
                        _assistant(
                            [
                                ToolCall(
                                    id="write-1",
                                    name="write_file",
                                    arguments={
                                        "path": "blocked.txt",
                                        "content": "no",
                                    },
                                )
                            ],
                            stop_reason="tool_use",
                        ),
                        _assistant([TextContent("done")]),
                    ]
                ),
                workspace_root=root,
                storage_root=state,
                approvals=approvals,
            )
            try:
                return await coding.prompt("write blocked.txt")
            finally:
                await coding.close()

        asyncio.run(denied_scenario())
        assert not (root / "blocked.txt").exists()
        assert approvals.requests == []
        assert _read_events(events)[0]["hook"] == "deny"


def test_hooks_disabled_in_agent_and_session_service() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "workspace"
        root.mkdir()
        state = Path(temp) / "state"
        script = _write_script(root)
        events = root / "events.jsonl"
        _write_hooks(
            root,
            {
                "session_start": [
                    {
                        "name": "start",
                        "command": _hook_command(script, "record", events),
                    }
                ],
                "stop": [
                    {
                        "name": "stop",
                        "command": _hook_command(script, "record", events),
                    }
                ],
                "session_end": [
                    {
                        "name": "end",
                        "command": _hook_command(script, "record", events),
                    }
                ],
            },
        )
        # No local opt-in: workspace hooks must not run.
        with patch.dict(
            os.environ,
            {"LING_WORKSPACE_HOOKS": "", "LING_HOOKS_ENABLED": "1"},
        ):
            async def untrusted() -> None:
                service = SessionService(
                    _noop_emit,
                    model=MODEL,
                    stream_fn=ScriptedStreams(
                        [_assistant([TextContent("done")])]
                    ),
                    storage_root=state,
                )
                try:
                    await service.start("hello", str(root))
                    await asyncio.wait_for(
                        service.wait_for_idle(), timeout=5
                    )
                finally:
                    await service.close()

            asyncio.run(untrusted())
        assert _read_events(events) == []

        _trust(root)
        with patch.dict(
            os.environ,
            {"LING_WORKSPACE_HOOKS": "", "LING_HOOKS_ENABLED": "0"},
        ):
            async def disabled() -> None:
                service = SessionService(
                    _noop_emit,
                    model=MODEL,
                    stream_fn=ScriptedStreams(
                        [_assistant([TextContent("done")])]
                    ),
                    storage_root=state / "disabled",
                )
                try:
                    await service.start("hello", str(root))
                    await asyncio.wait_for(
                        service.wait_for_idle(), timeout=5
                    )
                finally:
                    await service.close()

            asyncio.run(disabled())
        assert _read_events(events) == []

        with patch.dict(
            os.environ,
            {"LING_WORKSPACE_HOOKS": "", "LING_HOOKS_ENABLED": "1"},
        ):
            async def enabled() -> None:
                service = SessionService(
                    _noop_emit,
                    model=MODEL,
                    stream_fn=ScriptedStreams(
                        [_assistant([TextContent("done")])]
                    ),
                    storage_root=state / "enabled",
                )
                try:
                    await service.start("hello", str(root))
                    await asyncio.wait_for(
                        service.wait_for_idle(), timeout=5
                    )
                finally:
                    await service.close()

            asyncio.run(enabled())
        recorded = _read_events(events)
        assert [item["event"] for item in recorded] == [
            "session_start",
            "stop",
            "session_end",
        ]


async def _noop_emit(event: dict[str, object]) -> None:
    return None


if __name__ == "__main__":
    test_hook_config_trust_disable_and_workspace_opt_in()
    test_hook_order_timeout_isolation_and_redacted_logs()
    test_redact_sensitive_text_masks_common_credentials()
    test_pre_tool_use_decisions_and_matcher()
    test_hook_events_payloads_and_stop_continuation()
    test_coding_agent_hook_lifecycle_and_denial()
    test_hooks_disabled_in_agent_and_session_service()
    print("ling agent hook tests passed")
