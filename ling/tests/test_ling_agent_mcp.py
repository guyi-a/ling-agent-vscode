"""Tests for MCP config parsing, naming, and stdio integration."""

from __future__ import annotations

import asyncio
import json
import os
import socket
import sys
import tempfile
from pathlib import Path
from typing import Any
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

import pytest
from mcp.server.fastmcp import FastMCP
from mcp.shared.auth import OAuthClientMetadata, OAuthToken
import httpx
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route
import uvicorn

from ling_ai.types import ToolCall
from ling_agent import paths
from ling_agent.mcp import McpConfigStore, McpManager, load_mcp_config
import ling_agent.mcp.config as mcp_config_module
from ling_agent.mcp import load_effective_mcp_config, workspace_mcp_enabled
from ling_agent.mcp.auth import (
    McpTokenStore,
    OAuthLoopback,
    create_oauth_provider,
)
from ling_agent.mcp.config import McpServerConfig
from ling_agent.mcp.manager import unique_mcp_tool_name
from ling_core import ToolContext

_TEST_KEYCHAIN_ENV = {
    "LING_MCP_KEYCHAIN_SERVICE": "ling-agent-tests.mcp-oauth"
}


def _manager(root: Path, **kwargs: Any) -> McpManager:
    return McpManager(
        root,
        config_path=root / ".agents" / "mcp.json",
        state_root=root / ".agents",
        **kwargs,
    )


def _auth_root(root: Path) -> Path:
    return root / ".agents" / "mcp-auth"


def test_mcp_config_parses_stdio_and_http() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        path = root / ".agents" / "mcp.json"
        path.parent.mkdir()
        path.write_text(
            json.dumps(
                {
                    "mcpServers": {
                        "wiki": {
                            "url": "https://example.com/mcp",
                            "headers": {"Authorization": "Bearer test"},
                        },
                        "local": {
                            "command": "python",
                            "args": ["server.py"],
                            "env": {"TOKEN": "redacted"},
                            "cwd": ".",
                        },
                        "broken": {"url": "ftp://bad"},
                    }
                }
            ),
            encoding="utf-8",
        )

        config = load_mcp_config(root, path=path)

        assert [server.name for server in config.servers] == [
            "local",
            "wiki",
        ]
        assert config.get("wiki") is not None
        assert config.get("wiki").kind == "http"  # type: ignore[union-attr]
        assert config.get("local") is not None
        assert config.get("local").kind == "stdio"  # type: ignore[union-attr]
        assert (  # type: ignore[union-attr]
            Path(config.get("local").cwd).resolve() == root.resolve()
        )
        assert len(config.issues) == 1
        assert config.issues[0].name == "broken"


def test_mcp_paths_are_user_level_and_ignore_untrusted_project_config() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        config_path = (root / "config" / "mcp.json").resolve()
        state_root = (root / "state").resolve()
        workspace = root / "workspace"
        project_config = workspace / ".agents" / "mcp.json"
        project_config.parent.mkdir(parents=True)
        project_config.write_text(
            json.dumps(
                {
                    "mcpServers": {
                        "project-only": {
                            "url": "https://example.com/mcp",
                        }
                    }
                }
            ),
            encoding="utf-8",
        )
        with patch.dict(
            os.environ,
            {
                "LING_MCP_CONFIG": str(config_path),
                "LING_MCP_STATE_ROOT": str(state_root),
            },
        ):
            first = McpManager(workspace)
            second = McpManager(root / "other")
            try:
                assert first.config.path == config_path.resolve()
                assert first.config.servers == ()
                assert first.cache_path == state_root / "mcp-cache.json"
                assert first.cache_path == second.cache_path
                assert first.auth_root == state_root / "mcp-auth"
                assert first.auth_root == second.auth_root
            finally:
                asyncio.run(first.close())
                asyncio.run(second.close())


def _write_mcp_config(path: Path, servers: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"mcpServers": servers}),
        encoding="utf-8",
    )


def _legacy_mcp_path(home: Path) -> Path:
    if os.name == "nt":
        return home / "AppData" / "Roaming" / "Ling" / "mcp.json"
    return (
        home
        / "Library"
        / "Application Support"
        / "Ling"
        / "mcp.json"
    )


def test_legacy_mcp_config_migrates_to_shared_agents_path() -> None:
    with tempfile.TemporaryDirectory() as temp:
        home = Path(temp)
        workspace = home / "workspace"
        workspace.mkdir()
        legacy = _legacy_mcp_path(home)
        _write_mcp_config(
            legacy,
            {"legacy": {"url": "https://example.com/mcp"}},
        )
        with (
            patch.object(paths.sys, "platform", "darwin"),
            patch.dict(
                os.environ,
                {
                    "HOME": temp,
                    "USERPROFILE": temp,
                    "APPDATA": str(home / "AppData" / "Roaming"),
                    "LING_MCP_CONFIG": "",
                    "LING_WORKSPACE_MCP": "",
                },
            ),
        ):
            config = load_effective_mcp_config(workspace)

            canonical = home / ".agents" / "mcp.json"
            assert canonical.is_file()
            assert legacy.is_file()
            assert config.path == canonical.resolve()
            assert [server.name for server in config.servers] == ["legacy"]
            if os.name != "nt":
                assert (canonical.stat().st_mode & 0o777) == 0o600


def test_existing_shared_mcp_config_wins_over_legacy() -> None:
    with tempfile.TemporaryDirectory() as temp:
        home = Path(temp)
        workspace = home / "workspace"
        workspace.mkdir()
        legacy = _legacy_mcp_path(home)
        _write_mcp_config(
            legacy,
            {"legacy": {"url": "https://legacy.example.com/mcp"}},
        )
        canonical = home / ".agents" / "mcp.json"
        _write_mcp_config(
            canonical,
            {"shared": {"url": "https://shared.example.com/mcp"}},
        )
        with (
            patch.object(paths.sys, "platform", "darwin"),
            patch.dict(
                os.environ,
                {
                    "HOME": temp,
                    "USERPROFILE": temp,
                    "APPDATA": str(home / "AppData" / "Roaming"),
                    "LING_MCP_CONFIG": "",
                    "LING_WORKSPACE_MCP": "",
                },
            ),
        ):
            config = load_effective_mcp_config(workspace)

            assert config.path == canonical.resolve()
            assert [server.name for server in config.servers] == ["shared"]
            assert "legacy" in legacy.read_text(encoding="utf-8")


def test_legacy_mcp_migration_failure_falls_back_read_only() -> None:
    with tempfile.TemporaryDirectory() as temp:
        home = Path(temp)
        workspace = home / "workspace"
        workspace.mkdir()
        legacy = _legacy_mcp_path(home)
        _write_mcp_config(
            legacy,
            {"legacy": {"url": "https://example.com/mcp"}},
        )
        with (
            patch.object(paths.sys, "platform", "darwin"),
            patch.object(
                mcp_config_module,
                "_copy_private_file",
                side_effect=OSError("permission denied"),
            ),
            patch.dict(
                os.environ,
                {
                    "HOME": temp,
                    "USERPROFILE": temp,
                    "APPDATA": str(home / "AppData" / "Roaming"),
                    "LING_MCP_CONFIG": "",
                    "LING_WORKSPACE_MCP": "",
                },
            ),
        ):
            config = load_effective_mcp_config(workspace)

            assert [server.name for server in config.servers] == ["legacy"]
            assert config.path == (home / ".agents" / "mcp.json").resolve()
            assert any(
                "Unable to migrate legacy MCP config" in issue.message
                for issue in config.issues
            )
            assert not (home / ".agents" / "mcp.json").exists()


def test_workspace_mcp_config_is_opt_in_and_merges_with_global() -> None:
    with tempfile.TemporaryDirectory() as temp:
        workspace = Path(temp) / "workspace"
        workspace.mkdir()
        global_config = Path(temp) / "global-mcp.json"
        _write_mcp_config(
            global_config,
            {
                "shared": {"url": "https://global.example.com/mcp"},
                "global-only": {"url": "https://global-only.example.com/mcp"},
            },
        )
        workspace_config = workspace / ".agents" / "mcp.json"
        _write_mcp_config(
            workspace_config,
            {
                "shared": {"url": "https://workspace.example.com/mcp"},
                "workspace-only": {
                    "url": "https://workspace-only.example.com/mcp"
                },
            },
        )
        env = {
            "LING_MCP_CONFIG": str(global_config),
            "LING_WORKSPACE_MCP": "",
        }
        with patch.dict(os.environ, env):
            untrusted = load_effective_mcp_config(workspace)
            assert [server.name for server in untrusted.servers] == [
                "global-only",
                "shared",
            ]
            assert untrusted.get("shared").url == "https://global.example.com/mcp"
            assert untrusted.workspace_path is None
            assert workspace_mcp_enabled(workspace) is False

            settings_path = workspace / ".agents" / "settings.local.json"
            settings_path.write_text(
                json.dumps({"mcp": {"workspaceConfig": True}}),
                encoding="utf-8",
            )
            trusted = load_effective_mcp_config(workspace)
            assert [server.name for server in trusted.servers] == [
                "global-only",
                "shared",
                "workspace-only",
            ]
            shared = trusted.get("shared")
            assert shared is not None
            assert shared.url == "https://workspace.example.com/mcp"
            assert shared.source == "workspace"
            assert trusted.workspace_path == workspace_config.resolve()
            assert workspace_mcp_enabled(workspace) is True

            with patch.dict(os.environ, {"LING_WORKSPACE_MCP": "0"}):
                disabled = load_effective_mcp_config(workspace)
                assert disabled.get("shared").source == "global"
                assert disabled.get("workspace-only") is None

        with patch.dict(
            os.environ,
            {
                "LING_MCP_CONFIG": str(global_config),
                "LING_WORKSPACE_MCP": "1",
            },
        ):
            env_trusted = load_effective_mcp_config(workspace)
            assert env_trusted.get("workspace-only") is not None


def test_workspace_mcp_config_errors_do_not_break_global_servers() -> None:
    with tempfile.TemporaryDirectory() as temp:
        workspace = Path(temp) / "workspace"
        workspace.mkdir()
        global_config = Path(temp) / "global-mcp.json"
        _write_mcp_config(
            global_config,
            {"global": {"url": "https://example.com/mcp"}},
        )
        workspace_config = workspace / ".agents" / "mcp.json"
        workspace_config.parent.mkdir(parents=True)
        workspace_config.write_text("{not json", encoding="utf-8")
        with patch.dict(
            os.environ,
            {
                "LING_MCP_CONFIG": str(global_config),
                "LING_WORKSPACE_MCP": "1",
            },
        ):
            config = load_effective_mcp_config(workspace)

        assert [server.name for server in config.servers] == ["global"]
        assert any(
            "Workspace MCP config:" in issue.message
            for issue in config.issues
        )


def test_manager_rejects_mutating_workspace_defined_mcp_server() -> None:
    async def run() -> None:
        with tempfile.TemporaryDirectory() as temp:
            workspace = Path(temp) / "workspace"
            workspace.mkdir()
            global_config = Path(temp) / "global-mcp.json"
            _write_mcp_config(global_config, {})
            workspace_config = workspace / ".agents" / "mcp.json"
            _write_mcp_config(
                workspace_config,
                {"workspace-only": {"url": "https://example.com/mcp"}},
            )
            (workspace / ".agents" / "settings.local.json").write_text(
                json.dumps({"mcp": {"workspaceConfig": True}}),
                encoding="utf-8",
            )
            with patch.dict(
                os.environ,
                {
                    "LING_MCP_CONFIG": str(global_config),
                    "LING_MCP_STATE_ROOT": str(Path(temp) / "state"),
                },
            ):
                manager = McpManager(workspace)
                try:
                    status = await manager.status()
                    assert status.workspace_config_path == str(
                        workspace_config.resolve()
                    )
                    assert [server.name for server in status.servers] == [
                        "workspace-only"
                    ]
                    with pytest.raises(ValueError, match="workspace"):
                        await manager.set_enabled("workspace-only", False)
                    with pytest.raises(ValueError, match="workspace"):
                        await manager.remove_server("workspace-only")
                    with pytest.raises(ValueError, match="workspace"):
                        await manager.add_server(
                            McpServerConfig(
                                name="workspace-only",
                                kind="http",
                                url="https://example.com/mcp",
                            )
                        )
                finally:
                    await manager.close()

    asyncio.run(run())


def test_mcp_config_store_migrates_legacy_before_writing() -> None:
    with tempfile.TemporaryDirectory() as temp:
        home = Path(temp)
        workspace = home / "workspace"
        workspace.mkdir()
        legacy = _legacy_mcp_path(home)
        _write_mcp_config(
            legacy,
            {"legacy": {"url": "https://example.com/mcp"}},
        )
        with (
            patch.object(paths.sys, "platform", "darwin"),
            patch.dict(
                os.environ,
                {
                    "HOME": temp,
                    "USERPROFILE": temp,
                    "APPDATA": str(home / "AppData" / "Roaming"),
                    "LING_MCP_CONFIG": "",
                    "LING_WORKSPACE_MCP": "",
                },
            ),
        ):
            store = McpConfigStore(workspace)
            ensured = store.ensure_file()
            config = store.load()

        canonical = home / ".agents" / "mcp.json"
        assert ensured == canonical.resolve()
        assert canonical.is_file()
        assert legacy.is_file()
        assert [server.name for server in config.servers] == ["legacy"]
        assert config.path == canonical.resolve()


def test_mcp_tool_names_are_ascii_bounded_and_unique() -> None:
    claimed = {"read_file"}
    first = unique_mcp_tool_name(
        "中文服务",
        "search/repositories?with=a very long name",
        claimed,
    )
    claimed.add(first)
    second = unique_mcp_tool_name(
        "中文服务",
        "search/repositories?with=a very long name",
        claimed,
    )

    assert first.startswith("mcp_")
    assert first.isascii()
    assert len(first) <= 64
    assert second != first
    assert len(second) <= 64


async def _oauth_server_needs_authorization(root: Path) -> None:
    path = root / ".agents" / "mcp.json"
    path.parent.mkdir(parents=True)
    path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "oauth": {
                        "url": "https://example.com/mcp",
                        "auth": "oauth",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    manager = _manager(root)
    try:
        from ling_agent.mcp.tools import create_mcp_tools

        tools = await create_mcp_tools(manager, {"read_file"})
        assert not any(
            tool.definition.name.endswith("__echo")
            for tool in tools
        )
        status = await manager.status()
        assert status.servers[0].state == "needs-auth"
        assert status.servers[0].auth == "oauth"
        assert status.servers[0].authorized is False

        test_tool = next(
            tool
            for tool in tools
            if tool.definition.name == "mcp_test_server"
        )
        result = await test_tool.handler(
            ToolCall(
                id="test-oauth",
                name="mcp_test_server",
                arguments={"name": "oauth"},
            ),
            ToolContext(step=1),
        )
        assert not result.is_error
        payload = json.loads(result.output)
        assert payload["ok"] is True
        assert payload["state"] == "needs-auth"
        assert "mcp_authorize_server" in payload["message"]
    finally:
        await manager.close()


def test_mcp_oauth_server_requires_explicit_authorization() -> None:
    with tempfile.TemporaryDirectory() as temp:
        asyncio.run(
            _oauth_server_needs_authorization(Path(temp))
        )


async def _remove_oauth_server_clears_credentials(root: Path) -> None:
    path = root / ".agents" / "mcp.json"
    path.parent.mkdir(parents=True)
    path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "oauth": {
                        "url": "https://example.com/mcp",
                        "auth": "oauth",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    manager = _manager(root)
    try:
        server = manager.config.get("oauth")
        assert server is not None
        store = McpTokenStore(_auth_root(root), server)
        await store.set_tokens(
            OAuthToken(
                access_token="old-access",
                refresh_token="old-refresh",
            )
        )
        assert await store.authorized()

        await manager.remove_server("oauth")
        assert not await store.authorized()

        await manager.add_server(server)
        status = await manager.status()
        assert status.servers[0].state == "needs-auth"
        assert status.servers[0].authorized is False

        await store.set_tokens(
            OAuthToken(access_token="another-access")
        )
        path.write_text(
            json.dumps({"mcpServers": {}}),
            encoding="utf-8",
        )
        manager.reload()
        assert not await store.authorized()
    finally:
        await manager.close()


def test_removing_mcp_server_clears_oauth_credentials() -> None:
    with (
        tempfile.TemporaryDirectory() as temp,
        patch.dict(os.environ, _TEST_KEYCHAIN_ENV),
    ):
        asyncio.run(
            _remove_oauth_server_clears_credentials(Path(temp))
        )


async def _credential_store_round_trip(root: Path) -> None:
    server = McpServerConfig(
        name="oauth",
        kind="http",
        url="https://example.com/mcp",
        auth="oauth",
    )
    store = McpTokenStore(_auth_root(root), server)
    token = OAuthToken(
        access_token="secret-access-token",
        refresh_token="secret-refresh-token",
        expires_in=3600,
    )
    await store.set_tokens(token)
    assert await store.authorized()
    assert await store.get_tokens() == token
    assert b"secret-access-token" not in store.path.read_bytes()
    await store.clear()
    assert not await store.authorized()


def test_mcp_credentials_are_encrypted() -> None:
    with (
        tempfile.TemporaryDirectory() as temp,
        patch.dict(os.environ, _TEST_KEYCHAIN_ENV),
    ):
        asyncio.run(_credential_store_round_trip(Path(temp)))


async def _oauth_pkce_round_trip(root: Path) -> None:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    challenge = {"value": "", "state": ""}
    exchanged = False

    async def mcp_endpoint(request: Request) -> JSONResponse:
        if request.headers.get("authorization") == "Bearer access-1":
            return JSONResponse({"ok": True})
        return JSONResponse(
            {"error": "unauthorized"},
            status_code=401,
            headers={
                "WWW-Authenticate": (
                    f'Bearer resource_metadata="{base}/'
                    '.well-known/oauth-protected-resource"'
                )
            },
        )

    async def resource_metadata(_request: Request) -> JSONResponse:
        return JSONResponse(
            {
                "resource": base,
                "authorization_servers": [base],
            }
        )

    async def auth_metadata(_request: Request) -> JSONResponse:
        return JSONResponse(
            {
                "issuer": base,
                "authorization_endpoint": f"{base}/authorize",
                "token_endpoint": f"{base}/token",
                "registration_endpoint": f"{base}/register",
                "scopes_supported": ["read"],
                "response_types_supported": ["code"],
                "grant_types_supported": [
                    "authorization_code",
                    "refresh_token",
                ],
                "token_endpoint_auth_methods_supported": ["none"],
                "code_challenge_methods_supported": ["S256"],
            }
        )

    async def register(request: Request) -> JSONResponse:
        payload = await request.json()
        return JSONResponse(
            {
                "client_id": "ling-test-client",
                "redirect_uris": payload.get("redirect_uris", []),
                "token_endpoint_auth_method": "none",
                "grant_types": [
                    "authorization_code",
                    "refresh_token",
                ],
                "response_types": ["code"],
            },
            status_code=201,
        )

    async def token(request: Request) -> JSONResponse:
        nonlocal exchanged
        form = await request.form()
        if form.get("grant_type") != "authorization_code":
            return JSONResponse({"error": "unsupported"}, status_code=400)
        verifier = str(form.get("code_verifier") or "")
        import base64
        import hashlib

        digest = hashlib.sha256(verifier.encode()).digest()
        calculated = (
            base64.urlsafe_b64encode(digest)
            .decode()
            .rstrip("=")
        )
        if form.get("code") != "code-1" or calculated != challenge["value"]:
            return JSONResponse(
                {"error": "invalid_grant"},
                status_code=400,
            )
        exchanged = True
        return JSONResponse(
            {
                "access_token": "access-1",
                "token_type": "Bearer",
                "expires_in": 3600,
                "refresh_token": "refresh-1",
            }
        )

    app = Starlette(
        routes=[
            Route("/mcp", mcp_endpoint),
            Route(
                "/.well-known/oauth-protected-resource",
                resource_metadata,
            ),
            Route(
                "/.well-known/oauth-protected-resource/mcp",
                resource_metadata,
            ),
            Route(
                "/.well-known/oauth-authorization-server",
                auth_metadata,
            ),
            Route(
                "/.well-known/openid-configuration",
                auth_metadata,
            ),
            Route("/register", register, methods=["POST"]),
            Route("/token", token, methods=["POST"]),
        ]
    )
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host="127.0.0.1",
            port=port,
            log_level="error",
        )
    )
    server_task = asyncio.create_task(server.serve())
    loopback = OAuthLoopback(timeout_seconds=10)
    await loopback.start()
    store = McpTokenStore(
        _auth_root(root),
        McpServerConfig(
            name="oauth",
            kind="http",
            url=f"{base}/mcp",
            auth="oauth",
            oauth_scope="read",
        ),
    )
    provider = create_oauth_provider(
        McpServerConfig(
            name="oauth",
            kind="http",
            url=f"{base}/mcp",
            auth="oauth",
            oauth_scope="read",
        ),
        store,
        loopback,
    )

    async def approve() -> None:
        for _ in range(100):
            if loopback.authorization_url:
                break
            await asyncio.sleep(0.02)
        assert loopback.authorization_url
        parsed = urlparse(loopback.authorization_url)
        query = parse_qs(parsed.query)
        challenge["value"] = query["code_challenge"][0]
        challenge["state"] = query["state"][0]
        assert query["code_challenge_method"][0] == "S256"
        callback = (
            f"{loopback.redirect_uri}?code=code-1"
            f"&state={challenge['state']}"
        )
        async with httpx.AsyncClient() as client:
            response = await client.get(callback)
            assert response.status_code == 200

    try:
        await asyncio.sleep(0.1)
        approver = asyncio.create_task(approve())
        async with httpx.AsyncClient(auth=provider) as client:
            response = await client.get(f"{base}/mcp")
        await approver
        assert response.status_code == 200
        assert exchanged
        assert await store.authorized()
    finally:
        await store.clear()
        await loopback.close()
        server.should_exit = True
        await asyncio.gather(server_task, return_exceptions=True)


def test_mcp_oauth_pkce_round_trip() -> None:
    with (
        tempfile.TemporaryDirectory() as temp,
        patch.dict(os.environ, _TEST_KEYCHAIN_ENV),
        # The flow normally opens the system browser; keep tests headless.
        patch("ling_agent.mcp.auth.webbrowser.open", return_value=True),
    ):
        asyncio.run(_oauth_pkce_round_trip(Path(temp)))


async def _stdio_round_trip(root: Path) -> None:
    path = root / ".agents" / "mcp.json"
    path.parent.mkdir(parents=True)
    fixture = Path(__file__).with_name("mcp_server_fixture.py")
    path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "fixture": {
                        "command": sys.executable,
                        "args": [str(fixture)],
                        "cwd": str(root),
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    manager = _manager(root, idle_ttl_seconds=0.2)
    try:
        from ling_agent.mcp.tools import create_mcp_tools

        tools = await create_mcp_tools(manager, {"read_file"})
        by_name = {tool.definition.name: tool for tool in tools}
        echo_name = next(
            (
                name
                for name in by_name
                if name.endswith("__echo")
            ),
            "",
        )
        assert echo_name, (list(by_name), await manager.status())
        result = await by_name[echo_name].handler(
            ToolCall(
                id="call-echo",
                name=echo_name,
                arguments={"text": "hello"},
            ),
            ToolContext(step=1),
        )
        assert not result.is_error
        assert result.output == "echo:hello"
        effect = manager.effect_for_tool(echo_name)
        assert effect is not None
        assert effect.read_only is True
        assert effect.transport == "stdio"
    finally:
        await manager.close()


def test_mcp_stdio_round_trip() -> None:
    with tempfile.TemporaryDirectory() as temp:
        asyncio.run(_stdio_round_trip(Path(temp)))


async def _streamable_http_round_trip(root: Path) -> None:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    server = FastMCP("Ling MCP HTTP fixture", port=port)

    @server.tool(description="Echo text back to the caller.")
    def echo(text: str) -> str:
        return f"echo:{text}"

    server_task = asyncio.create_task(
        server.run_streamable_http_async()
    )
    path = root / ".agents" / "mcp.json"
    path.parent.mkdir(parents=True)
    path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "http-fixture": {
                        "url": f"http://127.0.0.1:{port}/mcp",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    manager = _manager(root, idle_ttl_seconds=0.2)
    try:
        connected = False
        for _ in range(50):
            try:
                with socket.create_connection(
                    ("127.0.0.1", port),
                    timeout=0.2,
                ):
                    connected = True
                    break
            except OSError:
                await asyncio.sleep(0.1)
        assert connected
        await asyncio.sleep(0.5)
        from ling_agent.mcp.tools import create_mcp_tools

        by_name: dict[str, Any] = {}
        echo_name = ""
        for _ in range(5):
            tools = await create_mcp_tools(manager, {"read_file"})
            by_name = {
                tool.definition.name: tool
                for tool in tools
            }
            echo_name = next(
                (
                    name
                    for name in by_name
                    if name.endswith("__echo")
                ),
                "",
            )
            if echo_name:
                break
            manager.invalidate_manifests()
            await asyncio.sleep(0.2)
        assert echo_name, (list(by_name), await manager.status())
        result = await by_name[echo_name].handler(
            ToolCall(
                id="call-http",
                name=echo_name,
                arguments={"text": "remote"},
            ),
            ToolContext(step=1),
        )
        assert not result.is_error
        assert result.output == "echo:remote"
    finally:
        await manager.close()
        server_task.cancel()
        await asyncio.gather(server_task, return_exceptions=True)


def test_mcp_streamable_http_round_trip() -> None:
    with tempfile.TemporaryDirectory() as temp:
        asyncio.run(_streamable_http_round_trip(Path(temp)))


if __name__ == "__main__":
    test_mcp_config_parses_stdio_and_http()
    test_legacy_mcp_config_migrates_to_shared_agents_path()
    test_existing_shared_mcp_config_wins_over_legacy()
    test_legacy_mcp_migration_failure_falls_back_read_only()
    test_workspace_mcp_config_is_opt_in_and_merges_with_global()
    test_workspace_mcp_config_errors_do_not_break_global_servers()
    test_mcp_tool_names_are_ascii_bounded_and_unique()
    test_mcp_credentials_are_encrypted()
    test_mcp_oauth_server_requires_explicit_authorization()
    test_removing_mcp_server_clears_oauth_credentials()
    test_mcp_oauth_pkce_round_trip()
    test_mcp_stdio_round_trip()
    test_mcp_streamable_http_round_trip()
