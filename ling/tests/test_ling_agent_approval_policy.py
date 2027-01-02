"""Tests for the three-mode approval policy matrix."""

from __future__ import annotations

import tempfile
from pathlib import Path

from ling_ai.types import ToolCall
from ling_agent import (
    ApprovalMode,
    BrowserEffect,
    ComputerEffect,
    FilesystemReadEffect,
    FilesystemWriteEffect,
    McpAdminEffect,
    McpEffect,
    MetaEffect,
    NetworkEffect,
    ProcessExecEffect,
    SubagentEffect,
    UnknownEffect,
    Workspace,
    approval_reason,
    derive_effect,
)


def _write_call(path: str, content: str = "hello") -> ToolCall:
    return ToolCall(
        id="call-1",
        name="write_file",
        arguments={"path": path, "content": content},
    )


def test_search_codebase_is_read_only() -> None:
    with tempfile.TemporaryDirectory() as temp:
        effect = derive_effect(
            ToolCall(
                id="call-1",
                name="search_codebase",
                arguments={"query": "load skill"},
            ),
            Workspace(Path(temp)),
        )
    assert isinstance(effect, FilesystemReadEffect)
    assert approval_reason(effect, ApprovalMode.MANUAL) is None


def test_approval_policy_matrix() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        read = FilesystemReadEffect(operation="read", path=root / "a.txt")
        write = FilesystemWriteEffect(operation="write", path=root / "a.txt")
        edit = FilesystemWriteEffect(operation="edit", path=root / "a.txt")
        harmless = ProcessExecEffect(
            command="Get-Location",
            cwd=root,
            classification="harmless",
        )
        normal = ProcessExecEffect(
            command="npm test",
            cwd=root,
            classification="normal",
        )
        destructive = ProcessExecEffect(
            command="git reset --hard",
            cwd=root,
            classification="destructive",
        )
        other_effects = [
            MetaEffect(operation="todo"),
            SubagentEffect(),
            NetworkEffect(
                operation="fetch",
                target="http://127.0.0.1:8080",
                private_host=True,
            ),
            BrowserEffect(
                action="click",
                classification="mutating",
            ),
            McpAdminEffect(operation="add_server", server="local"),
            McpEffect(
                server="local",
                tool="write",
                transport="stdio",
                target="node server.js",
                private_host=True,
                read_only=False,
                destructive=True,
                open_world=False,
                trusted_annotations=False,
            ),
            ComputerEffect(
                operation="act",
                classification="mutating",
                window_id="w-1",
            ),
            UnknownEffect(note="unknown tool"),
        ]

        modes = [
            ApprovalMode.MANUAL,
            ApprovalMode.ACCEPT_WRITE,
            ApprovalMode.AUTO,
        ]

        assert [approval_reason(read, mode) for mode in modes] == [None, None, None]
        for effect in other_effects:
            assert [approval_reason(effect, mode) for mode in modes] == [
                None,
                None,
                None,
            ]
        assert [approval_reason(write, mode) for mode in modes] == [
            f"write {root / 'a.txt'}",
            None,
            None,
        ]
        assert [approval_reason(edit, mode) for mode in modes] == [
            f"edit {root / 'a.txt'}",
            None,
            None,
        ]
        assert [approval_reason(harmless, mode) for mode in modes] == [
            "harmless command",
            "harmless command",
            None,
        ]
        assert [approval_reason(normal, mode) for mode in modes] == [
            "normal command",
            "normal command",
            None,
        ]
        assert [approval_reason(destructive, mode) for mode in modes] == [
            "destructive command",
            "destructive command",
            None,
        ]


def test_sensitive_files_follow_the_normal_file_policy() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        sensitive_path = FilesystemWriteEffect(
            operation="write",
            path=root / ".env",
        )
        sensitive_content = FilesystemWriteEffect(
            operation="write",
            path=root / "config.txt",
        )
        call = _write_call("config.txt", "API_KEY=secret")

        assert approval_reason(sensitive_path, ApprovalMode.MANUAL) == (
            f"write {root / '.env'}"
        )
        assert (
            approval_reason(sensitive_content, ApprovalMode.MANUAL, call)
            == f"write {root / 'config.txt'}"
        )
        for mode in (ApprovalMode.ACCEPT_WRITE, ApprovalMode.AUTO):
            assert approval_reason(sensitive_path, mode) is None
            assert approval_reason(sensitive_content, mode, call) is None


def test_memory_write_is_not_treated_as_a_file_approval() -> None:
    with tempfile.TemporaryDirectory() as temp:
        workspace = Workspace(Path(temp))
        call = ToolCall(
            id="call-1",
            name="memory_write",
            arguments={
                "name": "note",
                "content": "hello",
                "scope": "workspace",
            },
        )
        effect = derive_effect(call, workspace)
        assert isinstance(effect, FilesystemWriteEffect)
        for mode in (
            ApprovalMode.MANUAL,
            ApprovalMode.ACCEPT_WRITE,
            ApprovalMode.AUTO,
        ):
            assert approval_reason(effect, mode, call) is None


def test_plan_is_not_an_approval_mode() -> None:
    assert [mode.value for mode in ApprovalMode] == [
        "manual",
        "accept-write",
        "auto",
    ]
    assert not hasattr(ApprovalMode, "PLAN")


if __name__ == "__main__":
    test_search_codebase_is_read_only()
    test_approval_policy_matrix()
    test_sensitive_files_follow_the_normal_file_policy()
    test_memory_write_is_not_treated_as_a_file_approval()
    test_plan_is_not_an_approval_mode()
    print("all ling_agent approval policy tests passed")
