"""Tests for project-local command allow rules."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest

from ling_agent.local_settings import (
    LocalSettingsStore,
    SETTINGS_RELATIVE_PATH,
    command_allow_pattern,
    command_allow_patterns,
    split_compound_command,
)


def test_command_allow_pattern_uses_command_prefix() -> None:
    assert command_allow_pattern("npm install") == "npm install:*"
    assert command_allow_pattern("git status") == "git status:*"
    assert command_allow_pattern("go test ./...") == "go test:*"
    assert command_allow_pattern("ls -la") == "ls:*"
    assert (
        command_allow_pattern(
            '"C:\\Program Files\\nodejs\\npm.cmd" install'
        )
        == '"C:\\Program Files\\nodejs\\npm.cmd" install:*'
    )
    assert command_allow_pattern("npm install && rm -rf build") is None
    assert command_allow_pattern("FOO=1 npm install") == "FOO=1 npm install"


def test_compound_commands_split_and_generate_one_rule_each() -> None:
    assert split_compound_command("git status && npm test") == [
        "git status",
        "npm test",
    ]
    assert split_compound_command(
        'echo "a && b" && npm test'
    ) == ['echo "a && b"', "npm test"]
    assert command_allow_patterns("git status && npm test") == [
        "git status:*",
        "npm test:*",
    ]
    assert command_allow_patterns("npm install && rm -rf build") == [
        "npm install:*",
        "rm:*",
    ]
    assert command_allow_patterns('echo "a && b" && npm test') == [
        'echo "a && b":*',
        "npm test:*",
    ]
    assert command_allow_patterns("npm install &&") == ["npm install &&"]
    assert command_allow_patterns("npm install > log.txt") == [
        "npm install > log.txt"
    ]
    assert command_allow_patterns("echo $(whoami)") == [
        "echo $(whoami)"
    ]
    assert command_allow_patterns(
        "a && b && c && d && e && f"
    ) == ["a && b && c && d && e && f"]


def test_quoted_and_exact_command_rules() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = LocalSettingsStore(root)
        command = (
            'Start-Sleep -Seconds 20; "slept 20s, now " '
            '+ (Get-Date -Format "HH:mm:ss")'
        )
        patterns = command_allow_patterns(command)
        assert patterns == [command]

        store.allow_commands(patterns)
        assert store.allows_command(command)

        quoted = '"C:\\Program Files\\nodejs\\npm.cmd" install'
        store.allow_commands(command_allow_patterns(quoted) or [])
        assert store.allows_command(quoted)
        assert not store.allows_command(
            '"C:\\Program Files\\nodejs\\npm.cmd" publish'
        )


def test_allow_rules_match_exact_and_prefix() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = LocalSettingsStore(root)
        assert not store.allows_command("npm install")
        assert not (root / SETTINGS_RELATIVE_PATH).exists()

        store.allow_command("git status")
        store.allow_command("npm:*")

        assert store.allows_command("git status")
        assert not store.allows_command("git status --short")
        assert store.allows_command("npm")
        assert store.allows_command("npm install")
        assert store.allows_command("npm    install")
        assert not store.allows_command("pnpm install")
        assert not store.allows_command("npm-not-really")
        assert not store.allows_command("npm install && echo done")

        store.allow_command("npm install:*")
        assert store.allows_command("npm install --save-dev")
        assert store.allows_command("npm publish")

        document = json.loads(
            (root / SETTINGS_RELATIVE_PATH).read_text(encoding="utf-8")
        )
        assert document["permissions"]["allowCommands"] == [
            "git status",
            "npm:*",
            "npm install:*",
        ]


def test_compound_requires_every_subcommand_allowed() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = LocalSettingsStore(root)
        store.allow_commands(["git:*", "npm:*"])

        assert store.allows_command("git status && npm test")
        assert not store.allows_command("git status && pnpm test")
        assert not store.allows_command("git status && npm test > log")

    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = LocalSettingsStore(root)
        store.allow_commands(["npm:*"])
        assert store.allows_command("npm install --save-dev")
        assert store.allows_command("npm publish")

    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = LocalSettingsStore(root)
        store.allow_commands(["git status:*", "npm test:*"])
        assert store.allows_command("git status && npm test")
        assert store.allows_command("npm test -- --watch && git status")
        assert not store.allows_command("git status && npm install")


def test_prefix_rule_can_be_narrower_than_the_executable() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = LocalSettingsStore(root)
        store.allow_command("npm install:*")

        assert store.allows_command("npm install")
        assert store.allows_command("npm install --save-dev")
        assert not store.allows_command("npm publish")
        assert not store.allows_command("pnpm install")


def test_complex_command_exact_rule_matches_only_same_command() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = LocalSettingsStore(root)
        command = "npm test > test.log"
        rule = command_allow_patterns(command)
        assert rule == [command]
        store.allow_commands(rule or [])
        assert store.allows_command(command)
        assert not store.allows_command("npm test > other.log")


def test_allow_rule_write_preserves_other_settings() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        path = root / SETTINGS_RELATIVE_PATH
        path.parent.mkdir(parents=True)
        path.write_text(
            json.dumps(
                {
                    "permissions": {"allowCommands": ["git status"]},
                    "theme": "dark",
                }
            ),
            encoding="utf-8",
        )

        LocalSettingsStore(root).allow_command("npm:*")

        document = json.loads(path.read_text(encoding="utf-8"))
        assert document["theme"] == "dark"
        assert document["permissions"]["allowCommands"] == [
            "git status",
            "npm:*",
        ]


def test_malformed_settings_file_is_tolerated() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        path = root / SETTINGS_RELATIVE_PATH
        path.parent.mkdir(parents=True)
        path.write_text("{not json", encoding="utf-8")

        store = LocalSettingsStore(root)
        assert not store.allows_command("npm install")

        store.allow_command("npm:*")
        assert store.allows_command("npm install")


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__]))
