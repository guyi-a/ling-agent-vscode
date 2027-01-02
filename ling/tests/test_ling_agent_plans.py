"""Tests for plan persistence and plan-mode tools."""

from __future__ import annotations

import asyncio
import tempfile
from pathlib import Path

import pytest

from ling_agent import (
    CommittedEventEnvelope,
    ToolResultCommitted,
    ToolTimelineItem,
    Workspace,
)
from ling_agent.plans import PlanStore
from ling_agent.tools.plan import create_plan_tools
from ling_ai.types import TextContent, ToolCall, ToolResultMessage
from ling_core import ToolContext
from ling_rpc.ui_events import RpcEventSink, _tool_entry


def _tool(tools: list, name: str):
    return next(
        item for item in tools if item.definition.name == name
    )


def test_plan_store_creates_markdown_file() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = PlanStore(root)
        store.bind(session_id="session-1", run_id="run-1")

        path = store.create("# Fix login flow\n\n1. Read the code")
        assert path.exists()
        assert path.parent == (root / ".agents" / "plans").resolve()
        assert "fix-login-flow" in path.name
        assert path.name.endswith("-development-plan.md")
        text = path.read_text(encoding="utf-8")
        assert text.startswith("---\n")
        assert "status: ready" in text
        assert "session: session-1" in text
        assert "run: run-1" in text
        assert "# Fix login flow" in text


def test_plan_store_restores_session_plan_after_resume() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        first = PlanStore(root)
        first.bind(session_id="session-1", run_id="run-1")
        path = first.create("# Development plan\n\nStep one")

        reopened = PlanStore(root)
        reopened.bind(session_id="session-1", run_id="run-2")
        updated = reopened.update("# Development plan\n\nStep two")

        assert updated == path
        assert "Step two" in path.read_text(encoding="utf-8")
        assert len(list((root / ".agents" / "plans").iterdir())) == 1


def test_plan_store_forked_session_keeps_source_plan_isolated() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        source = PlanStore(root)
        source.bind(session_id="session-source", run_id="run-1")
        source_path = source.create("# Source plan\n\nStep one")

        # Portable fork/rewind starts a fresh Ling session id in the same workspace.
        forked = PlanStore(root)
        forked.bind(session_id="session-forked", run_id="run-2")
        assert forked.current is None
        forked_path = forked.update("# Forked plan\n\nStep two")
        assert forked_path != source_path
        assert "Forked plan" in forked_path.read_text(encoding="utf-8")
        assert "session: session-forked" in forked_path.read_text(encoding="utf-8")
        assert "Source plan" in source_path.read_text(encoding="utf-8")
        assert "session: session-source" in source_path.read_text(encoding="utf-8")

        resumed_source = PlanStore(root)
        resumed_source.bind(session_id="session-source", run_id="run-3")
        assert resumed_source.current == source_path
        resumed_source.update("# Source plan\n\nStep one updated")
        assert "Step one updated" in source_path.read_text(encoding="utf-8")
        assert "Forked plan" in forked_path.read_text(encoding="utf-8")


def test_plan_store_update_reuses_file() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = PlanStore(root)

        path = store.create("# First plan\n\nStep one")
        updated = store.update("# First plan\n\nStep two")

        assert updated == path
        files = [
            item.resolve()
            for item in (root / ".agents" / "plans").iterdir()
        ]
        assert files == [path]
        text = path.read_text(encoding="utf-8")
        assert "Step two" in text
        assert "Step one" not in text


def test_plan_store_rejects_paths_outside_plans() -> None:
    with tempfile.TemporaryDirectory() as temp:
        store = PlanStore(Path(temp))
        with pytest.raises(ValueError):
            store.resolve("../outside.md")
        with pytest.raises(ValueError):
            store.resolve("notes.md")


def test_plan_tools_write_files_and_details() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        store = PlanStore(root)
        tools = create_plan_tools(store)
        create = _tool(tools, "create_plan")

        result = create.handler(
            ToolCall(
                id="call-1",
                name="create_plan",
                arguments={"plan": "# Ship it\n\n1. Do the thing"},
            ),
            ToolContext(step=1),
        )
        assert result.details["kind"] == "plan"
        assert result.details["path"].startswith(".agents/plans/")
        assert (root / result.details["path"]).is_file()

        update = _tool(tools, "update_plan")
        result = update.handler(
            ToolCall(
                id="call-2",
                name="update_plan",
                arguments={"plan": "# Ship it\n\n2. Do the other thing"},
            ),
            ToolContext(step=1),
        )
        assert result.details["kind"] == "plan"
        assert "other thing" in result.details["text"]


def test_todo_write_rejects_two_in_progress_items() -> None:
    with tempfile.TemporaryDirectory() as temp:
        tools = create_plan_tools(PlanStore(Path(temp)))
        todo = _tool(tools, "todo_write")
        with pytest.raises(ValueError):
            todo.handler(
                ToolCall(
                    id="call-1",
                    name="todo_write",
                    arguments={
                        "merge": True,
                        "todos": [
                            {
                                "id": "a",
                                "content": "A",
                                "status": "in_progress",
                            },
                            {
                                "id": "b",
                                "content": "B",
                                "status": "in_progress",
                            },
                        ],
                    },
                ),
                ToolContext(step=1),
            )


def test_todo_write_returns_structured_details() -> None:
    with tempfile.TemporaryDirectory() as temp:
        tools = create_plan_tools(PlanStore(Path(temp)))
        todo = _tool(tools, "todo_write")
        result = todo.handler(
            ToolCall(
                id="call-1",
                name="todo_write",
                arguments={
                    "merge": True,
                    "todos": [
                        {
                            "id": "1",
                            "content": "Read the code",
                            "status": "completed",
                        },
                        {
                            "id": "2",
                            "content": "Write the plan",
                            "status": "in_progress",
                            "activeForm": "Writing the plan",
                        },
                        {
                            "id": "3",
                            "content": "Obsolete step",
                            "status": "cancelled",
                        },
                    ],
                },
            ),
            ToolContext(step=1),
        )
        assert result.details["kind"] == "todo"
        assert result.details["todos"][1]["status"] == "in_progress"
        assert result.details["todos"][1]["activeForm"] == "Writing the plan"
        assert result.details["todos"][2]["status"] == "cancelled"


def test_todo_write_can_clear_the_list() -> None:
    with tempfile.TemporaryDirectory() as temp:
        tools = create_plan_tools(PlanStore(Path(temp)))
        todo = _tool(tools, "todo_write")
        result = todo.handler(
            ToolCall(
                id="call-clear",
                name="todo_write",
                arguments={"todos": []},
            ),
            ToolContext(step=1),
        )
        assert result.details == {"kind": "todo", "todos": []}
        assert result.output == "Cleared todos."


def test_todo_write_rejects_blank_content_and_active_form() -> None:
    with tempfile.TemporaryDirectory() as temp:
        tools = create_plan_tools(PlanStore(Path(temp)))
        todo = _tool(tools, "todo_write")
        with pytest.raises(ValueError):
            todo.handler(
                ToolCall(
                    id="call-blank-content",
                    name="todo_write",
                    arguments={
                        "todos": [
                            {"id": "1", "content": "  ", "status": "pending"},
                        ],
                    },
                ),
                ToolContext(step=1),
            )
        with pytest.raises(ValueError):
            todo.handler(
                ToolCall(
                    id="call-blank-active",
                    name="todo_write",
                    arguments={
                        "todos": [
                            {
                                "id": "1",
                                "content": "Inspect",
                                "status": "in_progress",
                                "activeForm": " ",
                            },
                        ],
                    },
                ),
                ToolContext(step=1),
            )


def test_plan_mode_injects_plan_tools_and_hides_file_edits() -> None:
    from ling_agent import CodingAgent
    from ling_ai.types import Model

    async def stream(*args, **kwargs):
        raise AssertionError("stream must not run")

    with tempfile.TemporaryDirectory() as temp:
        agent = CodingAgent(
            model=Model(
                id="test",
                provider="test",
                api="openai-completions",
            ),
            stream_fn=stream,
            workspace_root=Path(temp),
        )

        names = {
            tool.definition.name for tool in agent._create_tools()
        }
        assert "create_plan" not in names
        assert "update_plan" not in names
        assert "write_file" in names
        assert "edit_file" in names
        assert "run_command" in names
        assert "todo_write" in names
        assert "spawn_subagent" in names

        plan_names = {
            tool.definition.name
            for tool in agent._create_tools(plan_mode=True)
        }
        assert "create_plan" in plan_names
        assert "update_plan" in plan_names
        assert "write_file" not in plan_names
        assert "edit_file" not in plan_names
        assert "read_file" in plan_names
        assert "run_command" in plan_names
        assert "todo_write" in plan_names
        assert "spawn_subagent" in plan_names


def test_plan_tool_detail_is_rendered() -> None:
    item = ToolTimelineItem(
        id="call-1",
        run_id="run-1",
        turn_id="turn-1",
        created_seq=1,
        name="create_plan",
        arguments={"plan": "# Fix login\n\n1. Do it"},
        status="completed",
        output='{"path": ".agents/plans/x.md"}',
        details={
            "kind": "plan",
            "path": ".agents/plans/x.md",
            "text": "# Fix login\n\n1. Do it",
        },
    )
    entry = _tool_entry(item, waiting_for_approval=False)
    assert entry["tool"]["action"] == "Plan"
    assert entry["tool"]["detail"]["kind"] == "plan"
    assert entry["tool"]["detail"]["path"] == ".agents/plans/x.md"


def test_plan_created_event_is_emitted_once_per_create_plan() -> None:
    async def scenario() -> list[dict]:
        events: list[dict] = []

        async def emit(event: dict) -> None:
            events.append(event)

        sink = RpcEventSink(emit)
        result = ToolResultMessage(
            tool_call_id="call-1",
            tool_name="create_plan",
            content=[TextContent('{"path": ".agents/plans/x.md"}')],
            is_error=False,
            timestamp=1,
            details={
                "kind": "plan",
                "path": ".agents/plans/x.md",
                "text": "# Fix login",
            },
        )
        envelope = CommittedEventEnvelope(
            session_id="session-1",
            seq=1,
            event_id="event-1",
            run_id="run-1",
            turn_id="turn-1",
            step=1,
            event=ToolResultCommitted(result=result),
        )
        await sink.emit_committed(envelope)
        return events

    events = asyncio.run(scenario())
    created = [event for event in events if event.get("type") == "plan.created"]
    assert created == [
        {
            "type": "plan.created",
            "path": ".agents/plans/x.md",
            "sessionId": "session-1",
        }
    ]
