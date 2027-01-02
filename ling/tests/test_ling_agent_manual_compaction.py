"""Tests for auto/manual compaction events and manual compaction."""

from __future__ import annotations

import asyncio
import tempfile
from pathlib import Path

from ling_ai.events import DoneEvent, ErrorEvent, StartEvent
from ling_ai.stream import AssistantMessageEventStream
from ling_ai.types import (
    AssistantMessage,
    Context,
    Model,
    TextContent,
    Usage,
    UserMessage,
)

from ling_agent import CodingAgent, CompactionApplied, HarnessConfig
from ling_agent.compaction import (
    CompactionConfig,
    CompactionRow,
    build_summarizer_messages,
)

MODEL = Model(
    id="test-model",
    provider="test",
    api="openai-completions",
)


def _assistant(
    text: str,
    *,
    total_tokens: int = 0,
) -> AssistantMessage:
    return AssistantMessage(
        content=[TextContent(text)],
        provider=MODEL.provider,
        model=MODEL.id,
        usage=Usage(total_tokens=total_tokens),
        stop_reason="stop",
        timestamp=1,
    )


class ScriptedStreams:
    def __init__(self, messages: list[AssistantMessage]) -> None:
        self.messages = list(messages)
        self.contexts: list[list[object]] = []

    def __call__(
        self,
        model: Model,
        context: Context,
        options: object,
    ) -> AssistantMessageEventStream:
        self.contexts.append(list(context.messages))
        message = self.messages.pop(0)
        stream = AssistantMessageEventStream()
        stream.push(StartEvent(partial=message))
        if message.stop_reason == "error":
            stream.push(ErrorEvent(reason="error", error=message))
        else:
            stream.push(DoneEvent(reason=message.stop_reason, message=message))
        stream.end()
        return stream


def _auto_config() -> CompactionConfig:
    return CompactionConfig(
        window_nominal_tokens=1_000,
        window_usable_ratio=1.0,
        reserved_output_tokens=0,
        buffer_tokens=0,
        keep_last_user_turns=1,
        summarizer_timeout_seconds=5.0,
    )


def test_manual_compaction_completes_and_reprojects_context() -> None:
    async def run() -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            workspace = root / "workspace"
            workspace.mkdir()
            streams = ScriptedStreams(
                [
                    _assistant("first answer", total_tokens=500),
                    _assistant("second answer"),
                ]
            )
            events: list[dict[str, object]] = []
            summarized: list[list[str]] = []

            async def summarize(
                folded: list[CompactionRow],
                prior: str,
            ) -> str:
                summarized.append([row.id for row in folded])
                return "## 1. User Intent\nmanual summary"

            agent = CodingAgent(
                model=MODEL,
                stream_fn=streams,
                workspace_root=workspace,
                storage_root=root / "state",
                config=HarnessConfig(
                    compaction=CompactionConfig(
                        window_nominal_tokens=100_000,
                        keep_last_user_turns=5,
                    )
                ),
                summarize_fn=summarize,
                compaction_sink=events.append,
            )
            try:
                await agent.prompt("first question")
                before = agent.context_usage()
                events.clear()

                outcome = await agent.compact(instructions="focus on tests")

                assert outcome.status == "completed"
                assert outcome.compaction_id == outcome.record.id  # type: ignore[union-attr]
                assert outcome.record is not None
                assert outcome.record.summary == (
                    "## 1. User Intent\nmanual summary"
                )
                assert summarized == [["user:0", "assistant:1"]]
                assert [event["compaction"]["status"] for event in events] == [  # type: ignore[index]
                    "in_progress",
                    "completed",
                ]
                assert all(
                    event["compaction"]["mode"] == "manual"  # type: ignore[index]
                    for event in events
                )
                completed = events[-1]["compaction"]  # type: ignore[index]
                assert completed["compactionId"] == outcome.compaction_id
                assert completed["summary"] == outcome.record.summary
                assert completed["replacedCount"] == 2
                assert completed["estimatedAfterTokens"] < completed[
                    "estimatedBeforeTokens"
                ]

                after = agent.context_usage()
                assert after.compaction.active is True
                assert after.compaction.state == "compacted"
                assert after.used_tokens < before.used_tokens
                assert agent.session is not None
                committed = await agent.store.load_committed(
                    agent.session.session_id
                )
                assert sum(
                    isinstance(envelope.event, CompactionApplied)
                    for envelope in committed
                ) == 1

                await agent.prompt("second question")
                second_view = streams.contexts[1]
                assert any(
                    "compacted-summary" in getattr(message, "content", "")
                    for message in second_view
                    if isinstance(message, UserMessage)
                )
                assert second_view[-1].content == "second question"
            finally:
                await agent.close()

    asyncio.run(run())


def test_manual_compaction_skips_empty_session() -> None:
    async def run() -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            workspace = root / "workspace"
            workspace.mkdir()
            events: list[dict[str, object]] = []
            agent = CodingAgent(
                model=MODEL,
                stream_fn=ScriptedStreams([]),
                workspace_root=workspace,
                storage_root=root / "state",
                compaction_sink=events.append,
            )
            try:
                outcome = await agent.compact()
                assert outcome.status == "skipped"
                assert outcome.reason == "empty"
                assert [event["compaction"]["status"] for event in events] == [  # type: ignore[index]
                    "skipped"
                ]
                assert events[0]["compaction"]["mode"] == "manual"  # type: ignore[index]
            finally:
                await agent.close()

    asyncio.run(run())


def test_manual_compaction_failure_emits_event_and_keeps_context() -> None:
    async def run() -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            workspace = root / "workspace"
            workspace.mkdir()
            streams = ScriptedStreams(
                [
                    _assistant("first answer", total_tokens=100),
                    _assistant("second answer"),
                ]
            )
            events: list[dict[str, object]] = []

            async def summarize(
                folded: list[CompactionRow],
                prior: str,
            ) -> str:
                raise RuntimeError("summarizer exploded")

            agent = CodingAgent(
                model=MODEL,
                stream_fn=streams,
                workspace_root=workspace,
                storage_root=root / "state",
                summarize_fn=summarize,
                compaction_sink=events.append,
            )
            try:
                await agent.prompt("first question")
                events.clear()
                outcome = await agent.compact()
                assert outcome.status == "failed"
                assert outcome.error == "summarizer exploded"
                assert [event["compaction"]["status"] for event in events] == [  # type: ignore[index]
                    "in_progress",
                    "failed",
                ]
                assert events[-1]["compaction"]["error"] == "summarizer exploded"  # type: ignore[index]
                assert agent.session is not None
                assert agent.session.active_compaction is None
                assert agent.context_usage().compaction.state == "none"
                await agent.prompt("still works")
                assert len(streams.contexts) == 2
            finally:
                await agent.close()

    asyncio.run(run())


def test_manual_compaction_can_be_cancelled() -> None:
    async def run() -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            workspace = root / "workspace"
            workspace.mkdir()
            started = asyncio.Event()
            release = asyncio.Event()
            events: list[dict[str, object]] = []

            async def summarize(
                folded: list[CompactionRow],
                prior: str,
            ) -> str:
                started.set()
                await release.wait()
                return "late summary"

            agent = CodingAgent(
                model=MODEL,
                stream_fn=ScriptedStreams([_assistant("answer")]),
                workspace_root=workspace,
                storage_root=root / "state",
                summarize_fn=summarize,
                compaction_sink=events.append,
            )
            try:
                await agent.prompt("first question")
                events.clear()
                task = asyncio.create_task(agent.compact())
                await asyncio.wait_for(started.wait(), timeout=2)
                await agent.cancel()
                outcome = await asyncio.wait_for(task, timeout=2)
                assert outcome.status == "cancelled"
                assert [event["compaction"]["status"] for event in events] == [  # type: ignore[index]
                    "in_progress",
                    "cancelled",
                ]
                assert agent.session is not None
                assert agent.session.active_compaction is None
                release.set()
            finally:
                await agent.close()

    asyncio.run(run())


def test_auto_compaction_emits_progress_events() -> None:
    async def run() -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            workspace = root / "workspace"
            workspace.mkdir()
            streams = ScriptedStreams(
                [
                    _assistant("a" * 10_000),
                    _assistant("done"),
                ]
            )
            events: list[dict[str, object]] = []

            async def summarize(
                folded: list[CompactionRow],
                prior: str,
            ) -> str:
                return "## 1. User Intent\nauto summary"

            agent = CodingAgent(
                model=MODEL,
                stream_fn=streams,
                workspace_root=workspace,
                storage_root=root / "state",
                config=HarnessConfig(compaction=_auto_config()),
                summarize_fn=summarize,
                compaction_sink=events.append,
            )
            try:
                await agent.prompt("first")
                await agent.prompt("second")
                assert [event["compaction"]["status"] for event in events] == [  # type: ignore[index]
                    "in_progress",
                    "completed",
                ]
                assert all(
                    event["compaction"]["mode"] == "auto"  # type: ignore[index]
                    for event in events
                )
                completed = events[-1]["compaction"]  # type: ignore[index]
                assert completed["summary"] == (
                    "## 1. User Intent\nauto summary"
                )
                assert completed["replacedCount"] == 2
                assert completed["estimatedAfterTokens"] < completed[
                    "estimatedBeforeTokens"
                ]
                assert agent.session is not None
                assert agent.session.active_compaction is not None
            finally:
                await agent.close()

    asyncio.run(run())


def test_auto_compaction_failure_emits_event_without_blocking_turn() -> None:
    async def run() -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            workspace = root / "workspace"
            workspace.mkdir()
            streams = ScriptedStreams(
                [
                    _assistant("a" * 10_000),
                    _assistant("done"),
                ]
            )
            events: list[dict[str, object]] = []

            async def summarize(
                folded: list[CompactionRow],
                prior: str,
            ) -> str:
                raise RuntimeError("auto failed")

            agent = CodingAgent(
                model=MODEL,
                stream_fn=streams,
                workspace_root=workspace,
                storage_root=root / "state",
                config=HarnessConfig(compaction=_auto_config()),
                summarize_fn=summarize,
                compaction_sink=events.append,
            )
            try:
                await agent.prompt("first")
                await agent.prompt("second")
                assert [event["compaction"]["status"] for event in events] == [  # type: ignore[index]
                    "in_progress",
                    "failed",
                ]
                assert events[-1]["compaction"]["mode"] == "auto"  # type: ignore[index]
                assert events[-1]["compaction"]["error"] == "auto failed"  # type: ignore[index]
                assert agent.session is not None
                assert agent.session.active_compaction is None
            finally:
                await agent.close()

    asyncio.run(run())


def test_summarizer_messages_include_manual_focus() -> None:
    messages = build_summarizer_messages(
        [
            CompactionRow(
                id="user:0",
                order=0,
                role="user",
                content="hello",
            ),
        ],
        "",
        _auto_config(),
        instructions="focus on tests",
    )
    assert any(
        "focus on tests" in message.content
        for message in messages
    )
