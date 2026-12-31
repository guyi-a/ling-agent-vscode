"""Regression tests for credential isolation of tool subprocesses."""

from __future__ import annotations

import asyncio
import json
import os
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

from ling_ai.types import ToolCall
from ling_agent.command_process import start_command_process
from ling_agent.computer.helper_client import HelperClient
from ling_agent.mcp import McpManager
from ling_agent.mcp.tools import create_mcp_tools
from ling_agent.subprocess_env import (
    CREDENTIAL_ENV_NAMES,
    safe_subprocess_env,
)
from ling_core import ToolContext

_SECRET_ENV = {
    "LING_API_KEY": "sk-chat-secret",
    "LING_API_HEADERS": '{"Authorization":"Bearer secret"}',
    "LING_EMBEDDING_API_KEY": "sk-embed-secret",
    "LING_WEB_API_KEY": "sk-web-secret",
    "DEEPSEEK_API_KEY": "sk-deepseek-secret",
    "OPENAI_API_KEY": "sk-openai-secret",
    "ANTHROPIC_API_KEY": "sk-anthropic-secret",
    "ANTHROPIC_AUTH_TOKEN": "anthropic-token-secret",
    "ANTHROPIC_BASE_URL": "https://anthropic.example",
    "ANTHROPIC_MODEL": "claude-test",
}


def test_safe_subprocess_env_removes_credentials_and_keeps_runtime_env() -> None:
    base = {
        **_SECRET_ENV,
        "PATH": "/usr/bin",
        "CUSTOM_SAFE_VAR": "keep-me",
    }
    env = safe_subprocess_env(base=base)
    assert all(name not in env for name in CREDENTIAL_ENV_NAMES)
    assert env["PATH"] == "/usr/bin"
    assert env["CUSTOM_SAFE_VAR"] == "keep-me"

    with_overrides = safe_subprocess_env(
        base=base,
        overrides={"MCP_EXPLICIT": "1", "PYTHONIOENCODING": "utf-8"},
    )
    assert all(name not in with_overrides for name in CREDENTIAL_ENV_NAMES)
    assert with_overrides["MCP_EXPLICIT"] == "1"
    assert with_overrides["PYTHONIOENCODING"] == "utf-8"


async def _shell_env_probe(root: Path) -> dict[str, object]:
    script = root / "env_probe.py"
    script.write_text(
        "import json, os\n"
        f"keys = {list(CREDENTIAL_ENV_NAMES)!r}\n"
        "print(json.dumps({\n"
        "  'present': [key for key in keys if key in os.environ],\n"
        "  'has_path': bool(os.environ.get('PATH')),\n"
        "  'custom': os.environ.get('CUSTOM_SAFE_VAR'),\n"
        "}))\n",
        encoding="utf-8",
    )
    if os.name == "nt":
        command = subprocess.list2cmdline([sys.executable, str(script)])
    else:
        command = f"{shlex.quote(sys.executable)} {shlex.quote(str(script))}"
    handle = await start_command_process(
        command,
        cwd=str(root),
        max_output_chars=10_000,
    )
    outcome = await handle.wait_foreground(timeout_seconds=10)
    assert outcome.reason == "exit"
    assert outcome.exit_code == 0
    lines = [line for line in handle.tail().splitlines() if line.strip()]
    assert lines, handle.tail()
    return json.loads(lines[-1])


def test_shell_command_environment_excludes_model_credentials() -> None:
    with tempfile.TemporaryDirectory() as temp:
        with patch.dict(
            os.environ,
            {**_SECRET_ENV, "CUSTOM_SAFE_VAR": "keep-me"},
        ):
            result = asyncio.run(_shell_env_probe(Path(temp)))
    assert result["present"] == []
    assert result["has_path"] is True
    assert result["custom"] == "keep-me"


def test_computer_helper_environment_excludes_credentials() -> None:
    with patch.dict(
        os.environ,
        {**_SECRET_ENV, "CUSTOM_SAFE_VAR": "keep-me"},
    ):
        env = HelperClient()._environment()
    assert all(name not in env for name in CREDENTIAL_ENV_NAMES)
    assert env["CUSTOM_SAFE_VAR"] == "keep-me"
    assert env["PYTHONIOENCODING"] == "utf-8"
    assert env["LING_COMPUTER_HELPER"] == "1"


async def _mcp_env_probe(root: Path) -> dict[str, object]:
    fixture = Path(__file__).with_name("mcp_env_fixture.py")
    path = root / ".agents" / "mcp.json"
    path.parent.mkdir(parents=True)
    path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "envcheck": {
                        "command": sys.executable,
                        "args": [str(fixture)],
                        "env": {"MCP_EXPLICIT": "1"},
                        "cwd": str(root),
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    manager = McpManager(
        root,
        config_path=path,
        state_root=root / ".agents",
    )
    try:
        tools = await create_mcp_tools(manager, {"read_file"})
        tool = next(
            (
                item
                for item in tools
                if item.definition.name.endswith("__credential_env")
            ),
            None,
        )
        assert tool is not None, [item.definition.name for item in tools]
        result = await tool.handler(
            ToolCall(
                id="call-env",
                name=tool.definition.name,
                arguments={},
            ),
            ToolContext(step=1),
        )
        assert not result.is_error, result.output
        return json.loads(result.output)
    finally:
        await manager.close()


def test_mcp_stdio_subprocess_environment_excludes_credentials() -> None:
    with tempfile.TemporaryDirectory() as temp:
        with patch.dict(os.environ, _SECRET_ENV):
            result = asyncio.run(_mcp_env_probe(Path(temp)))
    assert result["present"] == []
    assert result["has_path"] is True
    assert result["explicit"] == "1"
