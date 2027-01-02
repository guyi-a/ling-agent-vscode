"""Deterministic local benchmarks for prompt, MCP, history, and stream paths."""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import tempfile
import time
from pathlib import Path

from ling_ai.types import (
    AssistantMessage,
    Model,
    TextContent,
    ToolCall,
    ToolResultMessage,
    Usage,
    UserMessage,
)

from ling_agent import CodingAgent, HarnessConfig, Workspace, load_skills
from ling_agent.events import (
    AssistantMessageCommitted,
    AssistantTextDelta,
    CommittedEventEnvelope,
    RunStarted,
    StreamFrameEnvelope,
    ToolResultCommitted,
    UserMessageCommitted,
)
from ling_agent.prompt import build_system_prompt
from ling_agent.timeline import TimelineProjector


def _rounds(ms: float) -> float:
    return round(ms, 3)


def benchmark_timeline(
    *,
    rounds: int = 400,
    deltas: int = 2000,
) -> dict[str, object]:
    projector = TimelineProjector("bench-session")
    seq = 0

    def envelope(
        event: object,
        run: str,
        *,
        message_id: str | None = None,
        call_id: str | None = None,
    ) -> CommittedEventEnvelope:
        nonlocal seq
        seq += 1
        return CommittedEventEnvelope(
            session_id="bench-session",
            seq=seq,
            event_id=f"e{seq}",
            run_id=run,
            turn_id="turn",
            step=1,
            event=event,  # type: ignore[arg-type]
            emitted_at=seq,
            message_id=message_id,
            call_id=call_id,
            approval_id=None,
        )

    started = time.perf_counter()
    for index in range(rounds):
        run = f"run-{index}"
        projector.push_committed(envelope(RunStarted(), run))
        user = UserMessage(content=f"question {index}", timestamp=1)
        projector.push_committed(
            envelope(
                UserMessageCommitted(message=user, display_text=user.content),
                run,
                message_id=f"user-{index}",
            )
        )
        call = ToolCall(
            id=f"call-{index}",
            name="read_file",
            arguments={"path": f"file-{index}.txt"},
        )
        assistant = AssistantMessage(
            content=[call],
            provider="bench",
            model="bench",
            usage=Usage(),
            stop_reason="tool_use",
            timestamp=1,
        )
        projector.push_committed(
            envelope(
                AssistantMessageCommitted(message=assistant),
                run,
                message_id=f"assistant-{index}",
            )
        )
        result = ToolResultMessage(
            tool_call_id=call.id,
            tool_name="read_file",
            content=[TextContent("x" * 100)],
            is_error=False,
            timestamp=1,
        )
        projector.push_committed(
            envelope(
                ToolResultCommitted(result=result),
                run,
                call_id=call.id,
            )
        )
    for frame_seq in range(1, deltas + 1):
        projector.push_frame(
            StreamFrameEnvelope(
                session_id="bench-session",
                run_id=f"run-{rounds - 1}",
                turn_id="turn",
                step=1,
                frame_seq=frame_seq,
                frame=AssistantTextDelta(delta="x"),
                message_id=f"assistant-{rounds - 1}",
            )
        )
    push_ms = (time.perf_counter() - started) * 1000
    snapshot_started = time.perf_counter()
    snapshot = projector.snapshot()
    snapshot_ms = (time.perf_counter() - snapshot_started) * 1000
    return {
        "items": len(snapshot.items),
        "committed_events": seq,
        "stream_deltas": deltas,
        "push_ms": _rounds(push_ms),
        "snapshot_ms": _rounds(snapshot_ms),
    }


def benchmark_prompt(
    *,
    memories: int = 100,
    iterations: int = 10,
) -> dict[str, object]:
    model = Model(id="bench", provider="bench", api="openai-completions")
    config = HarnessConfig()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        (root / "AGENTS.md").write_text(
            "# Project\n\n" + "Follow repository conventions.\n" * 200,
            encoding="utf-8",
        )
        memory_root = root / ".agents" / "memory"
        memory_root.mkdir(parents=True)
        for index in range(memories):
            (memory_root / f"memory-{index}.md").write_text(
                "---\n"
                f"name: memory-{index}\n"
                f"description: Memory {index}\n"
                "alwaysApply: true\n"
                "---\n\n"
                f"Memory body {index}.\n",
                encoding="utf-8",
            )
        workspace = Workspace(root, config)
        skills_root = (
            Path(__file__).resolve().parents[2] / ".agents" / "skills"
        )
        started = time.perf_counter()
        for _ in range(iterations):
            skills = load_skills(
                skills_root,
                root,
                global_root=root / "missing-global-skills",
            )
        skills_ms = (time.perf_counter() - started) * 1000 / iterations

        tool_names = [
            "read_file",
            "write_file",
            "edit_file",
            "run_command",
            "grep",
            "glob",
            "search_codebase",
            "load_skill",
        ]
        started = time.perf_counter()
        for _ in range(iterations):
            prompt = build_system_prompt(
                workspace,
                config=config,
                tool_names=tool_names,
                skills=skills.skills,
            )
        prompt_ms = (time.perf_counter() - started) * 1000 / iterations

        agent = CodingAgent(
            model=model,
            stream_fn=lambda *_args, **_kwargs: None,
            workspace_root=root,
            storage_root=root / "state",
            config=config,
            global_memory_root=root / "missing-global-memories",
            builtin_skills_root=skills_root,
            global_skills_root=root / "missing-global-skills",
        )
        started = time.perf_counter()
        for _ in range(iterations):
            tools = agent._create_tools()
        tools_ms = (time.perf_counter() - started) * 1000 / iterations
    return {
        "memories": memories,
        "prompt_chars": len(prompt.system_prompt),
        "skill_load_ms": _rounds(skills_ms),
        "prompt_build_ms": _rounds(prompt_ms),
        "base_tools_build_ms": _rounds(tools_ms),
        "base_tools": len(tools),
    }


async def benchmark_mcp_lazy() -> dict[str, object]:
    from ling_agent.mcp.manager import McpManager

    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "workspace"
        root.mkdir()
        state = Path(temp) / "state"
        config_path = Path(temp) / "mcp.json"
        config_path.write_text(
            json.dumps(
                {
                    "mcpServers": {
                        "bench": {
                            "type": "http",
                            "url": "http://127.0.0.1:1/mcp",
                        }
                    }
                }
            ),
            encoding="utf-8",
        )
        manager = McpManager(
            root,
            config_path=config_path,
            state_root=state,
        )
        # A cached manifest keeps the server lazy: no socket is opened.
        from ling_agent.mcp.manager import _cache_key

        server = manager.config.servers[0]
        manager.cache_path.parent.mkdir(parents=True, exist_ok=True)
        manager.cache_path.write_text(
            json.dumps(
                {
                    "servers": {
                        _cache_key(server): [
                            {
                                "remoteName": "ping",
                                "description": "Ping",
                                "inputSchema": {"type": "object"},
                            }
                        ]
                    }
                }
            ),
            encoding="utf-8",
        )
        manager._cache = {_cache_key(server): [
            {
                "remoteName": "ping",
                "description": "Ping",
                "inputSchema": {"type": "object"},
            }
        ]}
        started = time.perf_counter()
        for _ in range(10):
            tools = await manager.create_tools(set())
        elapsed_ms = (time.perf_counter() - started) * 1000 / 10
        await manager.close()
        return {
            "tools": len(tools),
            "create_tools_ms": _rounds(elapsed_ms),
            "connections": len(manager._connections),
        }


def benchmark_attachment() -> dict[str, object]:
    config = HarnessConfig()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace = Workspace(root, config)
        image = root / "large.png"
        payload = b"\x89PNG\r\n\x1a\n" + (b"x" * (4 * 1024 * 1024 - 8))
        image.write_bytes(payload)
        started = time.perf_counter()
        for _ in range(5):
            content = workspace.read_image("large.png")
        elapsed_ms = (time.perf_counter() - started) * 1000 / 5
        return {
            "image_bytes": len(payload),
            "encoded_chars": len(content.data),
            "read_image_ms": _rounds(elapsed_ms),
            "base64_ok": base64.b64decode(content.data) == payload,
        }


async def run_benchmarks() -> dict[str, object]:
    return {
        "timeline": benchmark_timeline(),
        "prompt": benchmark_prompt(),
        "mcp_lazy": await benchmark_mcp_lazy(),
        "attachment": benchmark_attachment(),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="print JSON only")
    args = parser.parse_args()
    result = asyncio.run(run_benchmarks())
    if args.json:
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    else:
        print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
