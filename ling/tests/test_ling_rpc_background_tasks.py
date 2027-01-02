"""RPC-level tests for background subagent notifications and continuation."""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from pathlib import Path
from typing import Any

from ling_agent.effects import ApprovalMode
from ling_agent import HarnessConfig
from ling_agent.events import BackgroundTasksCompleted
from ling_agent.subagents import SubagentError, SubagentResult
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
from ling_rpc.sessions import SessionService

MODEL = Model(
    id="test-model",
    provider="test",
    api="openai-completions",
)


class ScriptedStreams:
    def __init__(self, messages: list[AssistantMessage]) -> None:
        self.messages = list(messages)
        self.calls = 0

    def __call__(
        self,
        model: Model,
        context: Context,
        options: object,
    ) -> AssistantMessageEventStream:
        self.calls += 1
        if not self.messages:
            raise AssertionError("unexpected model call")
        message = self.messages.pop(0)
        stream = AssistantMessageEventStream()
        stream.push(StartEvent(partial=message))
        stream.push(DoneEvent(reason=message.stop_reason, message=message))
        stream.end()
        return stream


class FakeRunner:
    async def spawn_explore(
        self,
        description: str,
        prompt: str,
        *,
        call_id: str | None = None,
        cancel_event: asyncio.Event | None = None,
    ) -> SubagentResult:
        await asyncio.sleep(0.02)
        if cancel_event is not None and cancel_event.is_set():
            raise SubagentError("interrupted")
        return SubagentResult(
            summary=f"summary:{description}",
            trace=(),
        )


def _assistant(content: str) -> AssistantMessage:
    return AssistantMessage(
        content=[TextContent(content)],
        provider=MODEL.provider,
        model=MODEL.id,
        usage=Usage(),
        stop_reason="stop",
        timestamp=1,
    )


def _tool_assistant(call: ToolCall) -> AssistantMessage:
    return AssistantMessage(
        content=[call],
        provider=MODEL.provider,
        model=MODEL.id,
        usage=Usage(),
        stop_reason="tool_use",
        timestamp=1,
    )


def _command(seconds: float) -> str:
    if os.name == "nt":
        return (
            f"Start-Sleep -Milliseconds {int(seconds * 1000)}; "
            "Write-Output bgdone"
        )
    return f"sleep {seconds}; printf bgdone"


async def _emit(_event: dict[str, Any]) -> None:
    return None


async def _run(root: Path) -> None:
    workspace = root / "workspace"
    workspace.mkdir()
    streams = ScriptedStreams(
        [
            _assistant("main done"),
            _assistant("continued"),
        ]
    )
    service = SessionService(
        _emit,
        model=MODEL,
        stream_fn=streams,
        storage_root=root / "state",
    )
    try:
        await service.start("hello", str(workspace))
        await asyncio.wait_for(service.wait_for_idle(), timeout=3)
        session_id = service._session_id
        assert session_id is not None
        service._background_tasks._runner_factory = (
            lambda _workspace: FakeRunner()
        )

        for index in range(2):
            await service._background_tasks.submit(
                session_id=session_id,
                workspace_root=workspace,
                run_id="run-parent",
                tool_call_id=f"call-{index}",
                description=f"task {index}",
                prompt=f"prompt {index}",
            )

        snapshot = None
        for _ in range(200):
            snapshot = await service.snapshot()
            notices = [
                entry
                for entry in snapshot["entries"]
                if entry.get("kind") == "task-notification"
            ]
            assistant_texts = [
                entry["message"]["content"]
                for entry in snapshot["entries"]
                if entry.get("kind") == "message"
                and entry["message"]["role"] == "assistant"
            ]
            if notices and "continued" in assistant_texts:
                break
            await asyncio.sleep(0.02)

        assert snapshot is not None
        notices = [
            entry
            for entry in snapshot["entries"]
            if entry.get("kind") == "task-notification"
        ]
        assert len(notices) == 1
        assert len(notices[0]["tasks"]) == 2
        assistant_texts = [
            entry["message"]["content"]
            for entry in snapshot["entries"]
            if entry.get("kind") == "message"
            and entry["message"]["role"] == "assistant"
        ]
        assert assistant_texts[-1] == "continued"
        assert len(
            [text for text in assistant_texts if text == "continued"]
        ) == 1

        events = await service._history_store.load_committed(session_id)
        completed = [
            envelope.event
            for envelope in events
            if isinstance(envelope.event, BackgroundTasksCompleted)
        ]
        assert len(completed) == 1
        assert len(completed[0].tasks) == 2

        tasks = await service.background_list()
        assert len(tasks) == 2
        assert all(task["status"] == "completed" for task in tasks)
    finally:
        await service.close()


async def _run_command_detach(root: Path) -> None:
    workspace = root / "workspace"
    workspace.mkdir()
    command = _command(1.5)
    streams = ScriptedStreams(
        [
            _tool_assistant(
                ToolCall(
                    id="call-cmd",
                    name="run_command",
                    arguments={"command": command},
                )
            ),
            _assistant("started"),
            _assistant("continued"),
        ]
    )
    service = SessionService(
        _emit,
        model=MODEL,
        stream_fn=streams,
        storage_root=root / "state",
    )
    try:
        await service.start(
            "run it",
            str(workspace),
            approval_mode=ApprovalMode.AUTO,
        )
        tool_entry = None
        for _ in range(300):
            snapshot = await service.snapshot()
            tool_entry = next(
                (
                    entry
                    for entry in snapshot["entries"]
                    if entry.get("kind") == "tool"
                    and entry["tool"]["id"] == "call-cmd"
                ),
                None,
            )
            if (
                tool_entry is not None
                and tool_entry["tool"]["status"] == "Running"
            ):
                break
            await asyncio.sleep(0.02)
        assert tool_entry is not None
        assert tool_entry["tool"]["status"] == "Running"

        view = await service.background_tool_call("call-cmd")
        assert view["kind"] == "command"
        assert view["status"] == "running"
        assert view["outputPath"]

        detail = None
        for _ in range(300):
            snapshot = await service.snapshot()
            tool_entry = next(
                (
                    entry
                    for entry in snapshot["entries"]
                    if entry.get("kind") == "tool"
                    and entry["tool"]["id"] == "call-cmd"
                ),
                None,
            )
            detail = (
                tool_entry["tool"].get("detail")
                if tool_entry is not None
                else None
            )
            if isinstance(detail, dict) and detail.get("taskId"):
                break
            await asyncio.sleep(0.02)
        assert isinstance(detail, dict)
        assert tool_entry is not None
        assert tool_entry["tool"]["mode"] == "background"
        assert tool_entry["tool"]["taskId"] == view["id"]
        assert tool_entry["tool"]["logPath"]
        assert tool_entry["tool"]["logPath"] == detail["logPath"]
        assert detail["mode"] == "background"
        assert detail["taskId"] == view["id"]
        assert detail["logPath"]
        assert view["id"] in detail["logPath"]

        notices = []
        texts: list[str] = []
        for _ in range(400):
            snapshot = await service.snapshot()
            notices = [
                entry
                for entry in snapshot["entries"]
                if entry.get("kind") == "task-notification"
            ]
            texts = [
                entry["message"]["content"]
                for entry in snapshot["entries"]
                if entry.get("kind") == "message"
                and entry["message"]["role"] == "assistant"
            ]
            if notices and "continued" in texts:
                break
            await asyncio.sleep(0.02)
        assert len(notices) == 1
        notice = notices[0]["tasks"][0]
        assert notice["kind"] == "command"
        assert notice["exitCode"] == 0

        tasks = await service.background_list()
        assert len(tasks) == 1
        assert tasks[0]["status"] == "completed"
        assert tasks[0]["exitCode"] == 0
        assert "bgdone" in (tasks[0]["summary"] or "")
        assert Path(tasks[0]["outputPath"]).exists()
    finally:
        await service.close()


async def _run_command_backgrounded_by_tool(root: Path) -> None:
    workspace = root / "workspace"
    workspace.mkdir()
    command = _command(1.5)
    streams = ScriptedStreams(
        [
            _tool_assistant(
                ToolCall(
                    id="call-cmd",
                    name="run_command",
                    arguments={
                        "command": command,
                        "background": True,
                        "description": "Run the background test command",
                    },
                )
            ),
            _assistant("started"),
            _assistant("continued"),
        ]
    )
    service = SessionService(
        _emit,
        model=MODEL,
        stream_fn=streams,
        storage_root=root / "state",
    )
    try:
        await service.start(
            "run it",
            str(workspace),
            approval_mode=ApprovalMode.AUTO,
        )
        detail = None
        for _ in range(400):
            snapshot = await service.snapshot()
            tool_entry = next(
                (
                    entry
                    for entry in snapshot["entries"]
                    if entry.get("kind") == "tool"
                    and entry["tool"]["id"] == "call-cmd"
                ),
                None,
            )
            detail = (
                tool_entry["tool"].get("detail")
                if tool_entry is not None
                else None
            )
            if isinstance(detail, dict) and detail.get("taskId"):
                break
            await asyncio.sleep(0.02)
        assert isinstance(detail, dict)
        assert detail["mode"] == "background"
        assert detail["status"] == "running"

        notices = []
        texts: list[str] = []
        for _ in range(400):
            snapshot = await service.snapshot()
            notices = [
                entry
                for entry in snapshot["entries"]
                if entry.get("kind") == "task-notification"
            ]
            texts = [
                entry["message"]["content"]
                for entry in snapshot["entries"]
                if entry.get("kind") == "message"
                and entry["message"]["role"] == "assistant"
            ]
            if notices and "continued" in texts:
                break
            await asyncio.sleep(0.02)
        assert len(notices) == 1
        notice = notices[0]["tasks"][0]
        assert notice["kind"] == "command"
        assert notice["description"] == "Run the background test command"
        assert notice["exitCode"] == 0

        tasks = await service.background_list()
        assert len(tasks) == 1
        assert tasks[0]["status"] == "completed"
        assert tasks[0]["description"] == "Run the background test command"
        assert tasks[0]["exitCode"] == 0
        assert "bgdone" in (tasks[0]["summary"] or "")
    finally:
        await service.close()


async def _run_subagent_stop(root: Path) -> None:
    workspace = root / "workspace"
    workspace.mkdir()
    streams = ScriptedStreams([_assistant("main done")])
    service = SessionService(
        _emit,
        model=MODEL,
        stream_fn=streams,
        config=HarnessConfig(background_task_notify_debounce_ms=10_000),
        storage_root=root / "state",
    )

    class SlowRunner:
        async def spawn_explore(
            self,
            description: str,
            prompt: str,
            *,
            call_id: str | None = None,
            cancel_event: asyncio.Event | None = None,
        ) -> SubagentResult:
            if cancel_event is not None:
                try:
                    await asyncio.wait_for(cancel_event.wait(), timeout=5)
                except asyncio.TimeoutError:
                    pass
                if cancel_event.is_set():
                    raise SubagentError("interrupted")
            return SubagentResult(summary="done", trace=())

    try:
        await service.start("go", str(workspace))
        await asyncio.wait_for(service.wait_for_idle(), timeout=3)
        session_id = service._session_id
        assert session_id is not None
        service._background_tasks._runner_factory = (
            lambda _workspace: SlowRunner()
        )
        task = await service._background_tasks.submit(
            session_id=session_id,
            workspace_root=workspace,
            run_id="run-parent",
            tool_call_id="call-bg",
            description="slow subagent",
            prompt="slow",
        )
        for _ in range(200):
            current = await service._background_tasks.get(task.id)
            if current is not None and current.status == "running":
                break
            await asyncio.sleep(0.01)
        current = await service._background_tasks.get(task.id)
        assert current is not None and current.status == "running"

        stopped = await service.stop_subagent("call-bg")
        assert stopped["stopped"] is True
        assert stopped["kind"] == "background"
        assert stopped["task"]["status"] == "cancelled"
        again = await service.stop_subagent("call-bg")
        assert again["stopped"] is False
        assert again["task"]["status"] == "cancelled"
        missing = await service.stop_subagent("missing")
        assert missing == {"stopped": False}
    finally:
        await service.close()


async def _run_command_background_events_and_resume(root: Path) -> None:
    workspace = root / "workspace"
    workspace.mkdir()
    events: list[dict[str, Any]] = []

    async def emit(event: dict[str, Any]) -> None:
        events.append(event)

    command = _command(0.2)
    streams = ScriptedStreams(
        [
            _tool_assistant(
                ToolCall(
                    id="call-bg",
                    name="run_command",
                    arguments={
                        "command": command,
                        "background": True,
                        "description": "Run background lifecycle",
                    },
                )
            ),
            _assistant("started"),
        ]
    )
    config = HarnessConfig(background_task_notify_debounce_ms=10_000)
    service = SessionService(
        emit,
        model=MODEL,
        stream_fn=streams,
        config=config,
        storage_root=root / "state",
    )
    try:
        await service.start(
            "run it",
            str(workspace),
            approval_mode=ApprovalMode.AUTO,
        )
        for _ in range(400):
            updates = [
                event["task"]
                for event in events
                if event.get("type") == "background.updated"
                and isinstance(event.get("task"), dict)
                and event["task"].get("kind") == "command"
            ]
            if any(task.get("status") in ("completed", "failed") for task in updates):
                break
            await asyncio.sleep(0.02)
        updates = [
            event["task"]
            for event in events
            if event.get("type") == "background.updated"
            and isinstance(event.get("task"), dict)
            and event["task"].get("kind") == "command"
        ]
        statuses = [task.get("status") for task in updates]
        assert statuses[0] == "running"
        assert statuses[-1] == "completed"
        assert statuses.count("completed") == 1
        completed = updates[-1]
        assert completed["id"].startswith("task-")
        assert completed["toolCallId"] == "call-bg"
        assert completed["description"] == "Run background lifecycle"
        assert completed["exitCode"] == 0
        assert "bgdone" in (completed["summary"] or "")
        assert Path(completed["outputPath"]).exists()
        session_id = service._session_id
        assert session_id is not None
    finally:
        await service.close()

    restarted = SessionService(
        _emit,
        model=MODEL,
        stream_fn=ScriptedStreams([]),
        config=config,
        storage_root=root / "state",
    )
    try:
        opened = await restarted.open_session(session_id)
        tasks = opened["backgroundTasks"]
        assert len(tasks) == 1
        assert tasks[0]["id"] == completed["id"]
        assert tasks[0]["status"] == "completed"
        assert tasks[0]["exitCode"] == 0
        assert tasks[0]["description"] == "Run background lifecycle"
        assert "bgdone" in (tasks[0]["summary"] or "")
        assert tasks[0]["outputPath"] == completed["outputPath"]
    finally:
        await restarted.close()


async def _run_command_background_cancel(root: Path) -> None:
    workspace = root / "workspace"
    workspace.mkdir()
    events: list[dict[str, Any]] = []

    async def emit(event: dict[str, Any]) -> None:
        events.append(event)

    command = _command(5.0)
    streams = ScriptedStreams(
        [
            _tool_assistant(
                ToolCall(
                    id="call-cancel",
                    name="run_command",
                    arguments={
                        "command": command,
                        "background": True,
                        "description": "Long background command",
                    },
                )
            ),
            _assistant("started"),
        ]
    )
    service = SessionService(
        emit,
        model=MODEL,
        stream_fn=streams,
        config=HarnessConfig(background_task_notify_debounce_ms=10_000),
        storage_root=root / "state",
    )
    try:
        await service.start(
            "run it",
            str(workspace),
            approval_mode=ApprovalMode.AUTO,
        )
        task_id = None
        for _ in range(400):
            running = [
                event["task"]
                for event in events
                if event.get("type") == "background.updated"
                and isinstance(event.get("task"), dict)
                and event["task"].get("kind") == "command"
                and event["task"].get("status") == "running"
            ]
            if running:
                task_id = running[0]["id"]
                break
            await asyncio.sleep(0.02)
        assert isinstance(task_id, str) and task_id
        stopped = await service.stop_background_task(task_id)
        assert stopped["status"] == "cancelled"
        assert stopped["error"] == "Cancelled by the user."
        for _ in range(200):
            if any(
                event.get("type") == "background.updated"
                and isinstance(event.get("task"), dict)
                and event["task"].get("id") == task_id
                and event["task"].get("status") == "cancelled"
                for event in events
            ):
                break
            await asyncio.sleep(0.02)
        snapshot = await service.snapshot()
        views = snapshot["backgroundTasks"]
        assert len(views) == 1
        assert views[0]["id"] == task_id
        assert views[0]["status"] == "cancelled"
    finally:
        await service.close()


class BackgroundTasksRpcTest(unittest.IsolatedAsyncioTestCase):
    async def test_background_subagent_can_be_stopped_by_child_id(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            await _run_subagent_stop(Path(temp))

    async def test_background_tasks_batch_into_one_continuation(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            await _run(Path(temp))

    async def test_running_command_can_be_detached(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            await _run_command_detach(Path(temp))

    async def test_run_command_can_start_in_background(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            await _run_command_backgrounded_by_tool(Path(temp))

    async def test_background_command_events_and_resume_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            await _run_command_background_events_and_resume(Path(temp))

    async def test_background_command_cancel_event(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            await _run_command_background_cancel(Path(temp))


if __name__ == "__main__":
    unittest.main()
