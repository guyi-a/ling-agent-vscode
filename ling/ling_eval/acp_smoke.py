"""Repeatable real-sidecar ACP smoke test with a local fake model provider.

Requires a built `ling-cli` (`npm --prefix ling-cli run build`) and bundled
sidecar. No external network or real API key is used.
"""

from __future__ import annotations

import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
CLI_ROOT = REPO_ROOT / "ling-cli"
CLI_ENTRY = CLI_ROOT / "bin" / "ling.js"

PNG_BASE64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
    "+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def _content_text(messages: Any) -> list[str]:
    texts: list[str] = []
    if not isinstance(messages, list):
        return texts
    for message in messages:
        if not isinstance(message, dict):
            continue
        content = message.get("content")
        if isinstance(content, str):
            texts.append(content)
        elif isinstance(content, list):
            for part in content:
                if isinstance(part, dict) and isinstance(part.get("text"), str):
                    texts.append(part["text"])
    return texts


def _last_user_text(messages: Any) -> str:
    if not isinstance(messages, list):
        return ""
    for message in reversed(messages):
        if isinstance(message, dict) and message.get("role") == "user":
            content = message.get("content")
            if isinstance(content, str):
                return content
            if isinstance(content, list):
                return "\n".join(
                    str(part.get("text", ""))
                    for part in content
                    if isinstance(part, dict) and part.get("type") == "text"
                )
    return ""


def _sse(chunks: list[dict[str, Any]]) -> bytes:
    body = "".join(
        f"data: {json.dumps(chunk, ensure_ascii=False, separators=(',', ':'))}\n\n"
        for chunk in chunks
    )
    return (body + "data: [DONE]\n\n").encode("utf-8")


def _text_chunks(text: str, *, usage: bool = True) -> bytes:
    middle = max(1, len(text) // 2)
    pieces = [text[:middle], text[middle:]] if len(text) > 1 else [text]
    chunks: list[dict[str, Any]] = []
    for index, piece in enumerate(pieces):
        if not piece:
            continue
        chunks.append(
            {
                "id": "chatcmpl-smoke",
                "object": "chat.completion.chunk",
                "choices": [
                    {
                        "index": 0,
                        "delta": (
                            {"role": "assistant", "content": piece}
                            if index == 0
                            else {"content": piece}
                        ),
                        "finish_reason": None,
                    }
                ],
            }
        )
    chunks.append(
        {
            "id": "chatcmpl-smoke",
            "object": "chat.completion.chunk",
            "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
            **(
                {
                    "usage": {
                        "prompt_tokens": 12,
                        "completion_tokens": 4,
                        "total_tokens": 16,
                    }
                }
                if usage
                else {}
            ),
        }
    )
    return _sse(chunks)


def _tool_call_chunks() -> bytes:
    return _sse(
        [
            {
                "id": "chatcmpl-smoke",
                "object": "chat.completion.chunk",
                "choices": [
                    {
                        "index": 0,
                        "delta": {
                            "role": "assistant",
                            "content": None,
                            "tool_calls": [
                                {
                                    "index": 0,
                                    "id": "call-smoke-1",
                                    "type": "function",
                                    "function": {
                                        "name": "read_file",
                                        "arguments": json.dumps(
                                            {"path": "hello.txt"}
                                        ),
                                    },
                                }
                            ],
                        },
                        "finish_reason": None,
                    }
                ],
            },
            {
                "id": "chatcmpl-smoke",
                "object": "chat.completion.chunk",
                "choices": [
                    {
                        "index": 0,
                        "delta": {},
                        "finish_reason": "tool_calls",
                    }
                ],
                "usage": {
                    "prompt_tokens": 10,
                    "completion_tokens": 5,
                    "total_tokens": 15,
                },
            },
        ]
    )


class FakeProvider:
    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []
        self.lock = threading.Lock()
        provider = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, _format: str, *_args: object) -> None:
                return None

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length)
                try:
                    payload = json.loads(raw.decode("utf-8"))
                except Exception:
                    payload = {}
                with provider.lock:
                    provider.requests.append(payload)
                messages = payload.get("messages", [])
                texts = _content_text(messages)
                joined = "\n".join(texts)
                last = _last_user_text(messages)
                last_message = (
                    messages[-1]
                    if isinstance(messages, list)
                    and messages
                    and isinstance(messages[-1], dict)
                    else {}
                )
                last_is_tool = (
                    last_message.get("role") == "tool"
                    and "HELLO_SMOKE"
                    in "\n".join(_content_text([last_message]))
                )
                if (
                    "<compact-control>" in joined
                    or "You are compacting the conversation" in joined
                    or "CRITICAL: Respond with TEXT ONLY" in joined
                ):
                    body = _text_chunks(
                        "## 1. User Intent\n\nSmoke summary.",
                        usage=False,
                    )
                elif last_is_tool:
                    body = _text_chunks("TOOL_OK")
                elif "SMOKE_TOOL" in last:
                    body = _tool_call_chunks()
                elif "SMOKE_IMAGE" in last:
                    body = _text_chunks("IMAGE_OK")
                elif "SMOKE_CMD" in last:
                    body = _text_chunks("COMMAND_OK")
                elif "SMOKE_RESUME" in last:
                    body = _text_chunks("RESUME_OK")
                else:
                    body = _text_chunks("SMOKE_OK")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(
            target=self.server.serve_forever,
            daemon=True,
        )
        self.thread.start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def take_requests(self) -> list[dict[str, Any]]:
        with self.lock:
            items = list(self.requests)
            self.requests.clear()
            return items


class AcpClient:
    def __init__(self, env: dict[str, str], workspace: Path, state: Path) -> None:
        self.proc = subprocess.Popen(
            [
                "node",
                str(CLI_ENTRY),
                "acp",
                "-w",
                str(workspace),
                "--storage-root",
                str(state),
                "--mode",
                "auto",
                "--effort",
                "low",
            ],
            cwd=CLI_ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            text=True,
            bufsize=1,
        )
        self.queue: queue.Queue[dict[str, Any] | None] = queue.Queue()
        self.notifications: list[dict[str, Any]] = []
        self.stderr_lines: list[str] = []
        self.next_id = 0
        self.reader = threading.Thread(target=self._read_stdout, daemon=True)
        self.reader.start()
        self.stderr_reader = threading.Thread(
            target=self._read_stderr,
            daemon=True,
        )
        self.stderr_reader.start()

    def _read_stdout(self) -> None:
        assert self.proc.stdout is not None
        for line in self.proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(message, dict):
                self.queue.put(message)
        self.queue.put(None)

    def _read_stderr(self) -> None:
        assert self.proc.stderr is not None
        for line in self.proc.stderr:
            self.stderr_lines.append(line.rstrip())
            if len(self.stderr_lines) > 200:
                self.stderr_lines.pop(0)

    def send(self, message: dict[str, Any]) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.write(
            json.dumps(message, ensure_ascii=False, separators=(",", ":"))
            + "\n"
        )
        self.proc.stdin.flush()

    def _handle_message(self, message: dict[str, Any]) -> None:
        if message.get("method") == "session/update":
            update = message.get("params", {}).get("update")
            if isinstance(update, dict):
                self.notifications.append(update)
            return
        if message.get("method") == "session/request_permission":
            self.send(
                {
                    "jsonrpc": "2.0",
                    "id": message.get("id"),
                    "result": {
                        "outcome": {
                            "outcome": "selected",
                            "optionId": "allow_once",
                        }
                    },
                }
            )
            return
        if message.get("method") == "elicitation/create":
            self.send(
                {
                    "jsonrpc": "2.0",
                    "id": message.get("id"),
                    "result": {"action": "cancel"},
                }
            )

    def pump_until(self, predicate, timeout: float = 60.0) -> dict[str, Any] | None:
        deadline = time.time() + timeout
        while time.time() < deadline:
            remaining = max(0.05, deadline - time.time())
            try:
                message = self.queue.get(timeout=remaining)
            except queue.Empty:
                break
            if message is None:
                break
            if "id" in message and "method" not in message:
                if predicate(message):
                    return message
                continue
            self._handle_message(message)
            if predicate(message):
                return message
        raise TimeoutError(
            f"ACP smoke timed out; stderr={self.stderr_tail()}"
        )

    def request(
        self,
        method: str,
        params: dict[str, Any],
        timeout: float = 60.0,
    ) -> Any:
        self.next_id += 1
        request_id = self.next_id
        self.send(
            {
                "jsonrpc": "2.0",
                "id": request_id,
                "method": method,
                "params": params,
            }
        )
        message = self.pump_until(
            lambda item: item.get("id") == request_id
            and item.get("method") is None,
            timeout,
        )
        assert message is not None
        if "error" in message:
            raise AssertionError(
                f"{method} failed: {message['error']} stderr={self.stderr_tail()}"
            )
        return message.get("result")

    def wait_update(self, predicate, timeout: float = 10.0) -> dict[str, Any]:
        for update in self.notifications:
            if predicate(update):
                return update
        deadline = time.time() + timeout
        while time.time() < deadline:
            before = len(self.notifications)
            try:
                self.pump_until(lambda _item: False, timeout=0.2)
            except TimeoutError:
                pass
            for update in self.notifications[before:]:
                if predicate(update):
                    return update
            if any(
                predicate(update) for update in self.notifications[before:]
            ):
                break
        for update in self.notifications:
            if predicate(update):
                return update
        raise AssertionError(
            "missing ACP update; saw "
            f"{[update.get('sessionUpdate') for update in self.notifications]} "
            f"stderr={self.stderr_tail()}"
        )

    def stderr_tail(self) -> str:
        return "\n".join(self.stderr_lines[-20:])

    def close(self) -> None:
        try:
            if self.proc.stdin is not None:
                self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait(timeout=5)


def _updates(
    notifications: list[dict[str, Any]],
    kind: str,
) -> list[dict[str, Any]]:
    return [
        update
        for update in notifications
        if update.get("sessionUpdate") == kind
    ]


def _agent_text(notifications: list[dict[str, Any]]) -> str:
    text = ""
    for update in _updates(notifications, "agent_message_chunk"):
        content = update.get("content")
        if isinstance(content, dict) and isinstance(content.get("text"), str):
            text += content["text"]
    return text


def run_smoke() -> dict[str, Any]:
    if not CLI_ENTRY.exists():
        raise RuntimeError(
            "Missing ling-cli/bin/ling.js; build ling-cli first."
        )
    provider = FakeProvider()
    try:
        with tempfile.TemporaryDirectory(prefix="ling-acp-smoke-") as temp:
            root = Path(temp)
            workspace = root / "workspace"
            workspace.mkdir()
            (workspace / "hello.txt").write_text(
                "HELLO_SMOKE\n",
                encoding="utf-8",
            )
            docs = workspace / "docs"
            docs.mkdir()
            (docs / "my notes.md").write_text(
                "# Notes\n\nSmoke reference.\n",
                encoding="utf-8",
            )
            commands = workspace / ".agents" / "commands"
            commands.mkdir(parents=True)
            (commands / "review.md").write_text(
                "---\n"
                "description: Smoke review command\n"
                "argument-hint: '[args]'\n"
                "---\n\n"
                "SMOKE_CMD Review: $ARGUMENTS\n",
                encoding="utf-8",
            )
            config_dir = root / ".config" / "ling-agent"
            config_dir.mkdir(parents=True)
            (config_dir / "config.json").write_text(
                json.dumps(
                    {
                        "version": 2,
                        "activeProviderId": "smoke",
                        "activeModelId": "smoke-model",
                        "providers": [
                            {
                                "id": "smoke",
                                "name": "Smoke",
                                "api": "openai-completions",
                                "baseUrl": f"http://127.0.0.1:{provider.port}/v1",
                                "apiKey": "dummy-smoke-key",
                                "models": [
                                    {
                                        "id": "smoke-model",
                                        "label": "Smoke Model",
                                        "contextWindowTokens": 200000,
                                        "defaultEffort": "low",
                                        "supportsVision": True,
                                    }
                                ],
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            mcp_path = root / "mcp.json"
            mcp_path.write_text(
                json.dumps({"mcpServers": {}}),
                encoding="utf-8",
            )
            env = dict(os.environ)
            env.update(
                {
                    "HOME": str(root),
                    "XDG_CONFIG_HOME": str(root / ".config"),
                    "NO_COLOR": "1",
                    "LING_COMPUTER_ENABLED": "0",
                    "LING_MCP_CONFIG": str(mcp_path),
                    "LING_MCP_STATE_ROOT": str(root / "mcp-state"),
                    "LING_GLOBAL_MEMORY_ROOT": str(root / "global-memory"),
                }
            )
            state = root / "state"
            checks: dict[str, Any] = {}

            first = AcpClient(env, workspace, state)
            try:
                initialized = first.request(
                    "initialize",
                    {
                        "protocolVersion": 1,
                        "clientInfo": {"name": "orca", "version": "smoke"},
                    },
                )
                agent_caps = initialized["agentCapabilities"]
                assert agent_caps["sessionCapabilities"]["resume"] is not None
                assert agent_caps["sessionCapabilities"]["delete"] is not None
                checks["initialize"] = True

                created = first.request(
                    "session/new",
                    {"cwd": str(workspace), "mcpServers": []},
                )
                session_id = created["sessionId"]
                commands_update = first.wait_update(
                    lambda update: update.get("sessionUpdate")
                    == "available_commands_update"
                )
                command_names = [
                    command["name"]
                    for command in commands_update["availableCommands"]
                ]
                assert "compact" in command_names
                assert "review" in command_names
                checks["commands"] = command_names

                image_result = first.request(
                    "session/prompt",
                    {
                        "sessionId": session_id,
                        "prompt": [
                            {"type": "text", "text": "SMOKE_IMAGE"},
                            {
                                "type": "image",
                                "mimeType": "image/png",
                                "data": PNG_BASE64,
                            },
                        ],
                    },
                )
                assert image_result["stopReason"] == "end_turn"
                assert "IMAGE_OK" in _agent_text(first.notifications)
                image_requests = provider.take_requests()
                assert any(
                    "data:image/png;base64," in json.dumps(request)
                    for request in image_requests
                ), "provider did not receive image block"
                title_update = first.wait_update(
                    lambda update: update.get("sessionUpdate")
                    == "session_info_update"
                )
                assert title_update["title"] == "SMOKE_IMAGE"
                usage_update = first.wait_update(
                    lambda update: update.get("sessionUpdate") == "usage_update"
                )
                assert usage_update["size"] > 0, usage_update
                checks["image_prompt"] = True
                checks["title_usage"] = True

                tool_result = first.request(
                    "session/prompt",
                    {
                        "sessionId": session_id,
                        "prompt": [{"type": "text", "text": "SMOKE_TOOL"}],
                    },
                )
                assert tool_result["stopReason"] == "end_turn"
                tool_calls = _updates(first.notifications, "tool_call")
                tool_updates = _updates(first.notifications, "tool_call_update")
                assert any(
                    call.get("toolCallId") == "call-smoke-1"
                    for call in tool_calls
                )
                assert any(
                    update.get("toolCallId") == "call-smoke-1"
                    and update.get("status") == "completed"
                    for update in tool_updates
                )
                tool_requests = provider.take_requests()
                assert any(
                    "HELLO_SMOKE" in json.dumps(request)
                    for request in tool_requests
                ), "tool result did not reach the model"
                assert "TOOL_OK" in _agent_text(first.notifications)
                checks["tool_updates"] = True

                command_result = first.request(
                    "session/prompt",
                    {
                        "sessionId": session_id,
                        "prompt": [
                            {
                                "type": "text",
                                "text": '/review SMOKE_CMD @"docs/my notes.md"',
                            }
                        ],
                    },
                )
                assert command_result["stopReason"] == "end_turn"
                command_requests = provider.take_requests()
                assert "COMMAND_OK" in _agent_text(first.notifications)
                command_json = json.dumps(command_requests)
                assert "The user invoked custom command `review`." in command_json
                assert "Referenced files" in command_json
                assert "docs/my notes.md" in command_json
                checks["custom_command_mention"] = True

                compact_result = first.request(
                    "session/prompt",
                    {
                        "sessionId": session_id,
                        "prompt": [{"type": "text", "text": "/compact"}],
                    },
                )
                assert compact_result["stopReason"] == "end_turn"
                compaction_update = first.wait_update(
                    lambda update: update.get("sessionUpdate")
                    == "compaction_update"
                    and update.get("status") == "completed"
                )
                assert "Smoke summary." in json.dumps(compaction_update)
                assert any(
                    "<compact-control>" in json.dumps(request)
                    for request in provider.take_requests()
                )
                checks["compaction"] = True
            finally:
                first.close()

            second = AcpClient(env, workspace, state)
            try:
                second.request(
                    "initialize",
                    {
                        "protocolVersion": 1,
                        "clientInfo": {"name": "orca", "version": "smoke"},
                    },
                )
                resumed = second.request(
                    "session/resume",
                    {
                        "sessionId": session_id,
                        "cwd": str(workspace),
                        "mcpServers": [],
                    },
                )
                assert isinstance(resumed.get("configOptions"), list)
                second.wait_update(
                    lambda update: update.get("sessionUpdate")
                    == "available_commands_update"
                )
                resume_result = second.request(
                    "session/prompt",
                    {
                        "sessionId": session_id,
                        "prompt": [{"type": "text", "text": "SMOKE_RESUME"}],
                    },
                )
                assert resume_result["stopReason"] == "end_turn"
                assert "RESUME_OK" in _agent_text(second.notifications)
                checks["resume"] = True

                deleted = second.request(
                    "session/delete",
                    {"sessionId": session_id},
                )
                assert deleted == {}
                listed = second.request(
                    "session/list",
                    {"cwd": str(workspace)},
                )
                assert all(
                    session.get("sessionId") != session_id
                    for session in listed.get("sessions", [])
                )
                checks["delete"] = True
            finally:
                second.close()
            return checks
    finally:
        provider.close()


def main() -> None:
    try:
        checks = run_smoke()
    except Exception as exc:
        print(f"ACP SMOKE FAILED: {exc}", file=sys.stderr)
        raise
    print("ACP SMOKE PASSED")
    print(json.dumps(checks, ensure_ascii=False, sort_keys=True))


if __name__ == "__main__":
    main()
