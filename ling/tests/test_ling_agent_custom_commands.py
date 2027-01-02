"""Tests for user-defined prompt commands in .agents/commands."""

from __future__ import annotations

import tempfile
from pathlib import Path

from ling_agent.commands import (
    MAX_COMMAND_FILE_BYTES,
    RESERVED_COMMAND_NAMES,
    command_to_payload,
    expand_custom_command,
    format_custom_command,
    global_commands_root,
    load_commands,
    workspace_commands_root,
)


def _write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def test_load_commands_discovers_global_and_workspace_with_override() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace = root / "workspace"
        shared_global = _write(
            root / "global" / "shared.md",
            "---\ndescription: Global shared\n---\nGlobal body\n",
        )
        workspace_review = _write(
            workspace_commands_root(workspace) / "review.md",
            "---\n"
            "description: Review a change\n"
            "argument-hint: '[path] [--fix]'\n"
            "---\n\n"
            "Review $1 in detail.\n",
        )
        shared_workspace = _write(
            workspace_commands_root(workspace) / "shared.md",
            "# Workspace heading\n\nWorkspace body\n",
        )
        # Non-markdown files, hidden files and nested directories are ignored.
        _write(workspace_commands_root(workspace) / "notes.txt", "ignored")
        _write(workspace_commands_root(workspace) / ".hidden.md", "ignored")
        _write(
            workspace_commands_root(workspace) / "nested" / "deep.md",
            "ignored",
        )

        result = load_commands(workspace, global_root=root / "global")
        assert [command.name for command in result.commands] == [
            "review",
            "shared",
        ]
        assert result.diagnostics == ()
        review, shared = result.commands
        assert review.description == "Review a change"
        assert review.argument_hint == "[path] [--fix]"
        assert review.body == "Review $1 in detail."
        assert review.path == workspace_review.resolve()
        assert shared.description == "Workspace heading"
        assert shared.body == "# Workspace heading\n\nWorkspace body"
        assert shared.path == shared_workspace.resolve()
        assert shared_global.resolve() not in {command.path for command in result.commands}
        assert result.roots == (
            workspace_commands_root(workspace.resolve()),
            root / "global",
        )


def test_load_commands_skips_invalid_files_with_diagnostics() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace = root / "workspace"
        commands_root = workspace_commands_root(workspace)
        _write(commands_root / "Bad_Name.md", "Valid body\n")
        _write(commands_root / "help.md", "Reserved body\n")
        _write(commands_root / "plan.md", "Reserved body\n")
        _write(commands_root / "empty.md", "---\ndescription: x\n---\n\n")
        _write(commands_root / "big.md", "x" * (MAX_COMMAND_FILE_BYTES + 1))
        (commands_root / "binary.md").write_bytes(b"\xff\xfe\x00")
        _write(
            commands_root / "valid.md",
            "Body first line.\nSecond line.\n",
        )

        result = load_commands(workspace, global_root=root / "missing")
        assert [command.name for command in result.commands] == ["valid"]
        valid = result.commands[0]
        assert valid.description == "Body first line."
        assert valid.argument_hint is None
        assert len(result.diagnostics) == 6
        joined = "\n".join(result.diagnostics)
        assert "invalid command name" in joined
        assert "is reserved" in joined
        assert "body must not be empty" in joined
        assert "exceeds" in joined
        assert "unable to read" in joined
        assert "help" in RESERVED_COMMAND_NAMES


def test_format_and_expand_custom_command_arguments() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        command_path = _write(
            workspace_commands_root(root) / "review.md",
            "---\ndescription: Review files\n---\n"
            "Review $1 and ${2} with $ARGUMENTS / ${ARGUMENTS}.\n",
        )
        result = load_commands(root, global_root=root / "missing")
        command = result.commands[0]
        assert command.path == command_path.resolve()
        rendered = format_custom_command(command, 'a.ts "two words"')
        assert "The user invoked custom command `review`." in rendered
        assert "Description: Review files" in rendered
        assert (
            'Review a.ts and two words with a.ts "two words" '
            '/ a.ts "two words".'
        ) in rendered
        assert "User arguments:" not in rendered

        plain = format_custom_command(command, "ignored")
        # The placeholder body still substitutes, even when extra args exist.
        assert "a.ts" not in plain

        _write(
            workspace_commands_root(root) / "plain.md",
            "No placeholders here.\n",
        )
        plain_command = next(
            item
            for item in load_commands(root, global_root=root / "missing").commands
            if item.name == "plain"
        )
        with_args = format_custom_command(plain_command, "do it")
        assert "User arguments:\ndo it" in with_args
        assert "Command instructions:\nNo placeholders here." in with_args
        without_args = format_custom_command(plain_command, "")
        assert "User arguments:\n(none)" in without_args

        truncated = format_custom_command(command, "", max_body_chars=10)
        assert "[command body truncated]" in truncated
        payload = command_to_payload(command, max_body_chars=10)
        assert payload["truncated"] is True
        assert payload["body"].endswith("[truncated]")
        assert payload["command_path"] == str(command_path.resolve())

        expanded, matched = expand_custom_command(
            "  /REVIEW  src/app.ts  ",
            result.commands,
        )
        assert matched is command
        assert "Review src/app.ts" in expanded
        unchanged, missing = expand_custom_command(
            "/missing arg",
            result.commands,
        )
        assert unchanged == "/missing arg"
        assert missing is None
        reserved = _write(
            workspace_commands_root(root) / "help.md",
            "Should not load as custom command.\n",
        )
        assert reserved.exists()
        reserved_expanded, reserved_missing = expand_custom_command(
            "/help",
            result.commands,
            reserved_names=("help",),
        )
        assert reserved_expanded == "/help"
        assert reserved_missing is None
        assert expand_custom_command("plain /review", result.commands) == (
            "plain /review",
            None,
        )


def test_global_commands_root_env_override(monkeypatch) -> None:
    monkeypatch.setenv("LING_GLOBAL_COMMANDS_ROOT", "/tmp/custom-commands")
    assert global_commands_root() == Path("/tmp/custom-commands")
