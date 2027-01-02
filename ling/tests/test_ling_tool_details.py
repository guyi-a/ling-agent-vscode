"""Tests for structured tool card details."""

from __future__ import annotations

import tempfile
from pathlib import Path

from ling_agent import (
    ApprovalKind,
    ApprovalRequest,
    ApprovalTimelineItem,
    FilesystemWriteEffect,
    ProcessExecEffect,
    ToolTimelineItem,
    Workspace,
)
from ling_agent.tools.files import create_mutation_tools
from ling_ai.types import ToolCall
from ling_core import ToolContext, ToolExecution
from ling_rpc.ui_events import _approval_request, _tool_entry


def _tool(tools: list, name: str):
    return next(
        item for item in tools if item.definition.name == name
    )


def _item(
    name: str,
    arguments: dict,
    *,
    output: str = "",
    error: str | None = None,
    details: object | None = None,
) -> ToolTimelineItem:
    return ToolTimelineItem(
        id="call-1",
        run_id="run-1",
        turn_id="turn-1",
        created_seq=1,
        name=name,
        arguments=arguments,
        status="completed",
        output=output,
        error=error,
        details=details,
    )


def test_tool_entry_exposes_structured_arguments_output_and_exit_code() -> None:
    item = _item(
        "run_command",
        {
            "command": "ls -la",
            "description": "List workspace files",
        },
        output="file.txt",
        error=None,
        details={"kind": "command", "mode": "foreground", "exitCode": 0},
    )

    tool = _tool_entry(item, waiting_for_approval=False)["tool"]

    assert tool["arguments"] == {
        "command": "ls -la",
        "description": "List workspace files",
    }
    assert tool["output"] == "file.txt"
    assert tool["error"] is None
    assert tool["exitCode"] == 0
    assert tool["mode"] == "foreground"
    assert "writeMeta" not in tool
    assert tool["detail"]["mode"] == "foreground"
    assert tool["detail"]["exitCode"] == 0


def test_failed_tool_entry_exposes_error_and_nonzero_exit_code() -> None:
    item = _item(
        "run_command",
        {"command": "exit 2"},
        output="boom",
        error="boom",
        details={"kind": "command", "mode": "foreground", "exitCode": 2},
    )

    tool = _tool_entry(item, waiting_for_approval=False)["tool"]

    assert tool["output"] == "boom"
    assert tool["error"] == "boom"
    assert tool["exitCode"] == 2
    assert sum("boom" in line for line in tool["details"]) == 1
    assert "error" not in tool["detail"]


def test_command_metadata_covers_timeout_cancel_and_truncation() -> None:
    timed_out = _tool_entry(
        _item(
            "run_command",
            {"command": "sleep 5", "description": "Wait"},
            output="exit_code: None\ntimed_out: true\ncancelled: false",
            details={
                "kind": "command",
                "mode": "foreground",
                "exitCode": None,
                "timedOut": True,
                "cancelled": False,
                "truncated": True,
            },
        ),
        waiting_for_approval=False,
    )["tool"]
    assert timed_out["status"] == "Completed"
    assert timed_out["mode"] == "foreground"
    assert timed_out["timedOut"] is True
    assert timed_out["truncated"] is True
    assert "cancelled" not in timed_out
    assert "exitCode" not in timed_out
    assert timed_out["detail"]["mode"] == "foreground"
    assert timed_out["detail"]["timedOut"] is True
    assert timed_out["detail"]["truncated"] is True
    assert "cancelled" not in timed_out["detail"]
    assert "exitCode" not in timed_out["detail"]

    cancelled = _tool_entry(
        _item(
            "run_command",
            {"command": "sleep 30"},
            output="exit_code: None\ntimed_out: false\ncancelled: true",
            details={
                "kind": "command",
                "mode": "foreground",
                "exitCode": None,
                "timedOut": False,
                "cancelled": True,
                "truncated": False,
            },
        ),
        waiting_for_approval=False,
    )["tool"]
    assert cancelled["cancelled"] is True
    assert cancelled["detail"]["cancelled"] is True
    assert "timedOut" not in cancelled
    assert "truncated" not in cancelled


def test_write_tool_entry_exposes_write_meta() -> None:
    item = _item(
        "write_file",
        {"path": "a.py", "content": "line1\nnew\n"},
        output="Wrote 11 bytes to a.py",
        details={
            "kind": "write",
            "previousContent": "line1\nold\n",
            "previousExists": True,
            "previousTruncated": False,
        },
    )

    tool = _tool_entry(item, waiting_for_approval=False)["tool"]

    assert tool["writeMeta"] == {
        "previousContent": "line1\nold\n",
        "previousExists": True,
        "previousTruncated": False,
    }


def test_approval_entry_exposes_call_id() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        approval = _approval_payload(
            "edit_file",
            {"path": "a.py"},
            FilesystemWriteEffect(operation="edit", path=root / "a.py"),
            root,
        )

    assert approval["id"] == "approval-1"
    assert approval["callId"] == "call-1"


def test_mcp_management_targets_show_operation() -> None:
    cases = [
        ("mcp_add_server", {"name": "klingai"}, "add klingai"),
        ("mcp_test_server", {"name": "klingai"}, "test klingai"),
        (
            "mcp_authorize_server",
            {"name": "klingai"},
            "authorize klingai",
        ),
        ("mcp_remove_server", {"name": "klingai"}, "remove klingai"),
        (
            "mcp_revoke_server_auth",
            {"name": "klingai"},
            "revoke auth klingai",
        ),
        (
            "mcp_set_enabled",
            {"name": "klingai", "enabled": True},
            "enable klingai",
        ),
        (
            "mcp_set_enabled",
            {"name": "klingai", "enabled": False},
            "disable klingai",
        ),
        ("mcp_list_servers", {}, "server inventory"),
        ("mcp_reload", {}, "reload manifests"),
    ]
    for name, arguments, expected in cases:
        entry = _tool_entry(
            _item(name, arguments),
            waiting_for_approval=False,
        )
        assert entry["tool"]["action"] == "MCP"
        assert entry["tool"]["target"] == expected


def test_plan_and_todo_have_distinct_actions() -> None:
    plan = _tool_entry(
        _item(
            "create_plan",
            {"plan": "# Implementation\n\nShip it."},
        ),
        waiting_for_approval=False,
    )
    todo = _tool_entry(
        _item(
            "todo_write",
            {
                "todos": [
                    {
                        "id": "1",
                        "content": "Inspect",
                        "status": "completed",
                    }
                ]
            },
        ),
        waiting_for_approval=False,
    )
    assert plan["tool"]["action"] == "Plan"
    assert todo["tool"]["action"] == "Todo"


def _approval_payload(
    tool_name: str,
    arguments: dict,
    effect,
    root: Path,
) -> dict:
    request = ApprovalRequest(
        kind=ApprovalKind.COMMAND
        if tool_name == "run_command"
        else ApprovalKind.EDIT,
        tool_name=tool_name,
        arguments=arguments,
        reason="test",
        workspace_root=root,
        effect=effect,
        effect_digest="digest",
    )
    item = ApprovalTimelineItem(
        id="approval-1",
        run_id="run-1",
        turn_id="turn-1",
        created_seq=1,
        call_id="call-1",
        request=request,
    )
    return _approval_request(item)


def test_approval_allow_always_metadata() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        edit = _approval_payload(
            "edit_file",
            {"path": "a.py"},
            FilesystemWriteEffect(operation="edit", path=root / "a.py"),
            root,
        )
        assert edit["allowAlways"]["kind"] == "mode"
        assert edit["allowAlways"]["mode"] == "accept-write"

        command = _approval_payload(
            "run_command",
            {"command": "npm install"},
            ProcessExecEffect(
                command="npm install",
                cwd=root,
                classification="normal",
            ),
            root,
        )
        assert command["allowAlways"]["kind"] == "command"
        assert 'npm' in command["allowAlways"]["label"]

        destructive = _approval_payload(
            "run_command",
            {"command": "Remove-Item -Recurse -Force build"},
            ProcessExecEffect(
                command="Remove-Item -Recurse -Force build",
                cwd=root,
                classification="destructive",
            ),
            root,
        )
        assert destructive["allowAlways"]["kind"] == "command"
        assert "Remove-Item" in destructive["allowAlways"]["label"]

        shell = _approval_payload(
            "run_command",
            {"command": "git status && npm test"},
            ProcessExecEffect(
                command="git status && npm test",
                cwd=root,
                classification="normal",
            ),
            root,
        )
        assert shell["allowAlways"]["kind"] == "command"
        assert "2 commands" in shell["allowAlways"]["label"]

        exact = _approval_payload(
            "run_command",
            {"command": "npm test > test.log"},
            ProcessExecEffect(
                command="npm test > test.log",
                cwd=root,
                classification="normal",
            ),
            root,
        )
        assert exact["allowAlways"]["kind"] == "command"
        assert "this command" in exact["allowAlways"]["label"]


def test_edit_tool_entry_has_diff_detail() -> None:
    item = _item(
        "edit_file",
        {
            "path": "a.py",
            "old_text": "def f():\n    return 1\n",
            "new_text": "def f():\n    return 2\n",
        },
        output="Edited a.py",
        details={"kind": "edit", "startLine": 3},
    )

    detail = _tool_entry(
        item,
        waiting_for_approval=False,
    )["tool"]["detail"]

    assert detail["kind"] == "diff"
    assert detail["path"] == "a.py"
    assert detail["added"] == 1
    assert detail["removed"] == 1
    assert any(
        row["type"] == "remove"
        and row["oldLine"] == 4
        and "return 1" in row["text"]
        for row in detail["rows"]
    )
    assert any(
        row["type"] == "add"
        and row["newLine"] == 4
        and "return 2" in row["text"]
        for row in detail["rows"]
    )


def test_write_tool_entry_has_previous_content_diff() -> None:
    item = _item(
        "write_file",
        {"path": "a.py", "content": "line1\nnew\n"},
        output="Wrote 11 bytes to a.py",
        details={
            "kind": "write",
            "previousContent": "line1\nold\n",
            "previousExists": True,
            "previousTruncated": False,
        },
    )

    detail = _tool_entry(
        item,
        waiting_for_approval=False,
    )["tool"]["detail"]

    assert detail["kind"] == "diff"
    assert detail["added"] == 1
    assert detail["removed"] == 1
    assert detail["truncated"] is False


def test_run_tool_entry_has_io_detail() -> None:
    item = _item(
        "run_command",
        {"command": "python a.py"},
        output="exit_code: 0\nstdout:\n1\n2\n",
    )

    detail = _tool_entry(
        item,
        waiting_for_approval=False,
    )["tool"]["detail"]

    assert detail == {
        "kind": "io",
        "input": "python a.py",
        "output": "exit_code: 0\nstdout:\n1\n2\n",
    }


def test_run_tool_entry_has_background_detail() -> None:
    item = _item(
        "run_command",
        {"command": "npm run build"},
        output="mode: background\n",
        details={
            "kind": "command",
            "mode": "background",
            "taskId": "task-1",
            "logPath": "/ws/.agents/background/task-1.log",
            "status": "running",
            "exitCode": None,
        },
    )

    tool = _tool_entry(
        item,
        waiting_for_approval=False,
    )["tool"]

    assert tool["mode"] == "background"
    assert tool["taskId"] == "task-1"
    assert tool["logPath"] == "/ws/.agents/background/task-1.log"
    detail = tool["detail"]
    assert detail["kind"] == "io"
    assert detail["mode"] == "background"
    assert detail["taskId"] == "task-1"
    assert detail["logPath"] == "/ws/.agents/background/task-1.log"
    assert detail["status"] == "running"
    assert "exitCode" not in detail


def test_web_tool_entries_use_web_action() -> None:
    search = _item(
        "web_search",
        {"query": "DeepSeek docs"},
        output='{"ok":true,"results":[]}',
    )
    fetch = _item(
        "web_fetch",
        {"url": "https://api-docs.deepseek.com/"},
        output='{"ok":true,"title":"Docs"}',
    )

    search_entry = _tool_entry(
        search,
        waiting_for_approval=False,
    )
    fetch_entry = _tool_entry(
        fetch,
        waiting_for_approval=False,
    )

    assert search_entry["tool"]["action"] == "Web"
    assert search_entry["tool"]["target"] == "DeepSeek docs"
    assert search_entry["tool"]["detail"]["input"] == "DeepSeek docs"
    assert fetch_entry["tool"]["action"] == "Web"
    assert fetch_entry["tool"]["target"].startswith(
        "https://api-docs.deepseek.com/"
    )
    assert (
        fetch_entry["tool"]["detail"]["input"]
        == "https://api-docs.deepseek.com/"
    )


def test_memory_tool_entries_use_memory_action() -> None:
    item = _item(
        "memory_write",
        {
            "name": "testing",
            "scope": "workspace",
        },
        output=(
            '{"ok":true,"scope":"workspace","name":"testing",'
            '"path":"E:/workspace/.agents/memory/testing.md"}'
        ),
    )
    entry = _tool_entry(item, waiting_for_approval=False)

    assert entry["tool"]["action"] == "Memory"
    assert entry["tool"]["target"] == "workspace:testing"
    assert entry["tool"]["detail"]["kind"] == "memory"
    assert entry["tool"]["detail"]["operation"] == "write"
    assert entry["tool"]["detail"]["scope"] == "workspace"
    assert entry["tool"]["detail"]["name"] == "testing"


def test_memory_list_has_structured_detail() -> None:
    item = _item(
        "memory_list",
        {},
        output=(
            '{"ok":true,"memories":[{"name":"style",'
            '"description":"Use concise output.",'
            '"scope":"workspace","alwaysApply":true,'
            '"globs":[],"path":".agents/memory/style.md"}],'
            '"diagnostics":[]}'
        ),
    )

    detail = _tool_entry(
        item,
        waiting_for_approval=False,
    )["tool"]["detail"]

    assert detail["kind"] == "memory"
    assert detail["operation"] == "list"
    assert detail["ok"] is True
    assert detail["memories"] == [
        {
            "name": "style",
            "description": "Use concise output.",
            "scope": "workspace",
            "alwaysApply": True,
            "globs": [],
            "path": ".agents/memory/style.md",
        }
    ]


def test_load_skill_has_markdown_detail() -> None:
    item = _item(
        "load_skill",
        {"name": "inline-visualization"},
        output=(
            '{"ok":true,"name":"inline-visualization",'
            '"description":"Render compact diagrams.",'
            '"body":"# Diagram\\n\\nUse an SVG.",'
            '"skill_path":"E:/skills/inline-visualization",'
            '"scripts_path":"E:/skills/inline-visualization/scripts"}'
        ),
    )

    detail = _tool_entry(
        item,
        waiting_for_approval=False,
    )["tool"]["detail"]

    assert detail == {
        "kind": "skill",
        "name": "inline-visualization",
        "description": "Render compact diagrams.",
        "body": "# Diagram\n\nUse an SVG.",
        "skillPath": "E:/skills/inline-visualization",
        "scriptsPath": "E:/skills/inline-visualization/scripts",
        "ok": True,
    }


def test_mutation_tools_attach_ui_details() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        (root / "a.py").write_text(
            "line1\nold\n",
            encoding="utf-8",
        )
        tools = create_mutation_tools(Workspace(root))

        write = _tool(tools, "write_file")
        result = write.handler(
            ToolCall(
                id="call-1",
                name="write_file",
                arguments={
                    "path": "a.py",
                    "content": "line1\nnew\n",
                },
            ),
            ToolContext(step=1),
        )
        assert isinstance(result, ToolExecution)
        assert result.details["previousContent"] == "line1\nold\n"
        assert result.details["previousExists"] is True

        edit = _tool(tools, "edit_file")
        result = edit.handler(
            ToolCall(
                id="call-2",
                name="edit_file",
                arguments={
                    "path": "a.py",
                    "old_text": "new",
                    "new_text": "newer",
                },
            ),
            ToolContext(step=1),
        )
        assert isinstance(result, ToolExecution)
        assert result.details["startLine"] == 2


def test_memory_tool_targets_include_scope_defaults() -> None:
    listed_global = _tool_entry(
        _item("memory_list", {"scope": "global"}, output='{"ok":true,"memories":[]}'),
        waiting_for_approval=False,
    )
    assert listed_global["tool"]["target"] == "global memories"

    listed_default = _tool_entry(
        _item("memory_list", {}, output='{"ok":true,"memories":[]}'),
        waiting_for_approval=False,
    )
    assert listed_default["tool"]["target"] == "memory inventory"

    written_default = _tool_entry(
        _item(
            "memory_write",
            {"name": "style"},
            output='{"ok":true,"scope":"workspace","name":"style"}',
        ),
        waiting_for_approval=False,
    )
    assert written_default["tool"]["target"] == "workspace:style"
    assert written_default["tool"]["action"] == "Memory"
