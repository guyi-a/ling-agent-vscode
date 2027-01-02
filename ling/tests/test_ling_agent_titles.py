from __future__ import annotations

import asyncio
import tempfile
from pathlib import Path

from ling_ai.types import TextContent, UserMessage

from ling_agent import SQLiteSessionStore, Session, UserAttachment
from ling_agent.titles import (
    MAX_SESSION_TITLE_CHARS,
    derive_session_title,
    normalize_session_title,
)


def test_normalize_session_title_collapses_and_truncates() -> None:
    assert normalize_session_title("  hello \n\t world  ") == "hello world"
    assert normalize_session_title("中文\n标题") == "中文 标题"
    assert normalize_session_title("   ") is None
    assert normalize_session_title(None) is None
    assert normalize_session_title("a\x00b") == "ab"
    long = "字" * (MAX_SESSION_TITLE_CHARS + 20)
    normalized = normalize_session_title(long)
    assert normalized is not None
    assert len(normalized) == MAX_SESSION_TITLE_CHARS


def test_derive_session_title_prefers_display_text_then_content_and_context() -> None:
    message = UserMessage(
        content=[TextContent("from content")],
        timestamp=1,
    )
    assert (
        derive_session_title(
            display_text="  display  text ",
            message=message,
            workspace_root="/tmp/example",
        )
        == "display text"
    )
    assert (
        derive_session_title(
            display_text="",
            message=message,
            workspace_root="/tmp/example",
        )
        == "from content"
    )
    assert (
        derive_session_title(
            display_text=None,
            message=UserMessage(content=[], timestamp=1),
            attachments=(
                UserAttachment(
                    relative_path=".agents/attachments/pic.png",
                    name="pic.png",
                    media_type="image/png",
                ),
            ),
            workspace_root="/tmp/example",
        )
        == "pic.png"
    )
    assert (
        derive_session_title(
            display_text=None,
            message=UserMessage(content="", timestamp=1),
            workspace_root="/tmp/example",
        )
        == "example"
    )


def test_session_auto_title_persists_and_rename_keeps_explicit() -> None:
    async def run() -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            store = SQLiteSessionStore(root / "sessions.db")
            try:
                session = await Session.create(
                    store,
                    workspace_root=root,
                    session_id="session-title",
                )
                await session.start_run(
                    UserMessage(content="  Hello\nworld  ", timestamp=1)
                )
                assert session.record.title == "Hello world"
                record = await store.get_session("session-title")
                assert record is not None
                assert record.title == "Hello world"

                renamed = await session.set_title("  新的   标题\n")
                assert renamed == "新的 标题"
                record = await store.get_session("session-title")
                assert record is not None
                assert record.title == "新的 标题"

                explicit = await Session.create(
                    store,
                    workspace_root=root,
                    title="Explicit",
                )
                await explicit.start_run(
                    UserMessage(content="ignored", timestamp=2)
                )
                assert explicit.record.title == "Explicit"

                try:
                    await session.set_title("   ")
                except ValueError:
                    pass
                else:
                    raise AssertionError("empty title should be rejected")
            finally:
                await store.close()

    asyncio.run(run())
