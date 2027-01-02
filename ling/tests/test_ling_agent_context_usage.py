from __future__ import annotations

from typing import Any

from ling_ai.types import (
    AssistantMessage,
    TextContent,
    Usage,
    UserMessage,
)

from ling_agent import (
    ContextCompactionUsage,
    ContextUsage,
    build_context_usage,
)
from ling_agent.compaction import CompactionConfig, CompactionRecord


def _assistant(
    text: str,
    *,
    total_tokens: int = 0,
) -> AssistantMessage:
    return AssistantMessage(
        content=[TextContent(text)],
        provider="test",
        model="test",
        usage=Usage(total_tokens=total_tokens),
        stop_reason="stop",
        timestamp=2,
    )


def _user(text: str, timestamp: int = 1) -> UserMessage:
    return UserMessage(content=text, timestamp=timestamp)


def test_context_usage_empty_session_reports_window_and_zero() -> None:
    config = CompactionConfig(window_nominal_tokens=100_000)
    usage = build_context_usage([], None, config)

    assert usage.context_window_tokens == 95_000
    assert usage.used_tokens == 0
    assert usage.used_tokens_source == "estimate"
    assert usage.used_tokens_estimated is True
    assert usage.threshold_tokens == 62_000
    assert usage.compaction.active is False
    assert usage.compaction.state == "none"
    assert usage.compaction.compaction_id is None
    assert usage.compaction.replaced_count == 0
    assert usage.compaction.estimated_before_tokens is None
    assert usage.compaction.summary_tokens == 0
    assert usage.to_dict() == {
        "contextWindowTokens": 95_000,
        "usedTokens": 0,
        "usedTokensSource": "estimate",
        "usedTokensEstimated": True,
        "thresholdTokens": 62_000,
        "compaction": {
            "active": False,
            "state": "none",
            "compactionId": None,
            "replacedCount": 0,
            "estimatedBeforeTokens": None,
            "summaryTokens": 0,
        },
    }


def test_context_usage_uses_latest_assistant_usage() -> None:
    config = CompactionConfig(window_nominal_tokens=100_000)
    usage = build_context_usage(
        [_user("hello"), _assistant("world", total_tokens=1_234)],
        None,
        config,
    )

    assert usage.used_tokens == 1_234
    assert usage.used_tokens_source == "assistant_usage"
    assert usage.used_tokens_estimated is False


def test_context_usage_estimates_tail_after_usage_anchor() -> None:
    config = CompactionConfig(
        window_nominal_tokens=100_000,
        chars_per_token=4,
    )
    usage = build_context_usage(
        [
            _user("hello"),
            _assistant("world", total_tokens=1_234),
            _user("x" * 400, timestamp=3),
        ],
        None,
        config,
    )

    assert usage.used_tokens == 1_234 + 100
    assert usage.used_tokens_source == "assistant_usage"
    assert usage.used_tokens_estimated is True


def test_context_usage_falls_back_to_estimate_without_usage() -> None:
    config = CompactionConfig(
        window_nominal_tokens=100_000,
        chars_per_token=4,
    )
    usage = build_context_usage(
        [
            _user("x" * 400),
            _assistant("answer", total_tokens=0),
        ],
        None,
        config,
    )

    assert usage.used_tokens == (400 + len("answer")) // 4
    assert usage.used_tokens_source == "estimate"
    assert usage.used_tokens_estimated is True


def test_context_usage_reports_post_compaction_value() -> None:
    config = CompactionConfig(
        window_nominal_tokens=100_000,
        chars_per_token=4,
    )
    messages = [
        _user("u" * 8_000),
        _assistant("a" * 8_000, total_tokens=10_000),
        _user("new question", timestamp=3),
        _assistant("new answer", total_tokens=0),
    ]
    active = CompactionRecord(
        id="compaction-1",
        through_message_id="assistant:1",
        summary="summary",
        replaced_message_ids=("user:0", "assistant:1"),
        replaced_count=2,
        estimated_tokens=10_001,
    )

    before = build_context_usage(messages, None, config)
    after = build_context_usage(messages, active, config)

    assert before.used_tokens > after.used_tokens
    assert after.used_tokens == (len("new question") + len("new answer")) // 4 + len("summary") // 4
    assert after.used_tokens_source == "estimate"
    assert after.used_tokens_estimated is True
    assert after.compaction.active is True
    assert after.compaction.state == "compacted"
    assert after.compaction.compaction_id == "compaction-1"
    assert after.compaction.replaced_count == 2
    assert after.compaction.estimated_before_tokens == 10_001
    assert after.compaction.summary_tokens == len("summary") // 4


def test_context_usage_uses_usage_after_compaction_anchor() -> None:
    config = CompactionConfig(window_nominal_tokens=100_000)
    active = CompactionRecord(
        id="compaction-1",
        through_message_id="assistant:1",
        summary="summary",
        replaced_message_ids=("user:0", "assistant:1"),
        replaced_count=2,
        estimated_tokens=10_001,
    )
    usage = build_context_usage(
        [
            _user("u" * 8_000),
            _assistant("a" * 8_000, total_tokens=10_000),
            _user("new question", timestamp=3),
            _assistant("new answer", total_tokens=50),
        ],
        active,
        config,
    )

    assert usage.used_tokens == 50
    assert usage.used_tokens_source == "assistant_usage"
    assert usage.used_tokens_estimated is False
    assert usage.compaction.active is True


def test_context_usage_validates_non_negative_integers() -> None:
    none_compaction = ContextCompactionUsage(
        active=False,
        state="none",
        compaction_id=None,
        replaced_count=0,
        estimated_before_tokens=None,
        summary_tokens=0,
    )
    valid: dict[str, Any] = {
        "context_window_tokens": 1_000,
        "used_tokens": 10,
        "used_tokens_source": "estimate",
        "used_tokens_estimated": True,
        "threshold_tokens": 1_024,
        "compaction": none_compaction,
    }

    ContextUsage(**valid)

    invalid_values: list[dict[str, Any]] = [
        {"context_window_tokens": -1},
        {"context_window_tokens": True},
        {"used_tokens": -1},
        {"used_tokens": False},
        {"threshold_tokens": -1},
        {"used_tokens_source": "unknown"},
        {"used_tokens_estimated": "yes"},
        {"compaction": None},
    ]
    for patch in invalid_values:
        try:
            ContextUsage(**{**valid, **patch})
        except ValueError:
            continue
        raise AssertionError(f"Expected ValueError for {patch!r}")

    invalid_compactions: list[dict[str, Any]] = [
        {
            "active": False,
            "state": "compacted",
            "compaction_id": None,
            "replaced_count": 0,
            "estimated_before_tokens": None,
            "summary_tokens": 0,
        },
        {
            "active": True,
            "state": "none",
            "compaction_id": "c1",
            "replaced_count": 0,
            "estimated_before_tokens": 1,
            "summary_tokens": 0,
        },
        {
            "active": True,
            "state": "compacted",
            "compaction_id": None,
            "replaced_count": 0,
            "estimated_before_tokens": 1,
            "summary_tokens": 0,
        },
        {
            "active": True,
            "state": "compacted",
            "compaction_id": "c1",
            "replaced_count": -1,
            "estimated_before_tokens": 1,
            "summary_tokens": 0,
        },
        {
            "active": True,
            "state": "compacted",
            "compaction_id": "c1",
            "replaced_count": 0,
            "estimated_before_tokens": -1,
            "summary_tokens": 0,
        },
        {
            "active": True,
            "state": "compacted",
            "compaction_id": "c1",
            "replaced_count": 0,
            "estimated_before_tokens": 1,
            "summary_tokens": -1,
        },
    ]
    for payload in invalid_compactions:
        try:
            ContextCompactionUsage(**payload)
        except ValueError:
            continue
        raise AssertionError(
            f"Expected ValueError for compaction payload {payload!r}"
        )


def test_context_breakdown_uses_claude_style_budget() -> None:
    from ling_agent import build_context_breakdown
    from ling_agent.compaction import CompactionConfig

    config = CompactionConfig()
    breakdown = build_context_breakdown([], None, config)
    assert breakdown.context_window_tokens == 950_000
    assert breakdown.threshold_tokens == 917_000
    assert breakdown.autocompact_buffer_tokens == 33_000
    assert breakdown.used_tokens == 0
    assert breakdown.free_space_tokens == 917_000
    categories = {item.id: item.tokens for item in breakdown.categories}
    assert categories["autocompact_buffer"] == 33_000
    assert categories["free_space"] == 917_000
    assert breakdown.to_dict()["categories"] == [
        {
            "id": "autocompact_buffer",
            "name": "Autocompact buffer",
            "tokens": 33_000,
        },
        {
            "id": "free_space",
            "name": "Free space",
            "tokens": 917_000,
        },
    ]


def test_context_breakdown_reconciles_provider_usage_with_overhead() -> None:
    from ling_agent import build_context_breakdown
    from ling_agent.compaction import CompactionConfig

    config = CompactionConfig(
        window_nominal_tokens=100_000,
        chars_per_token=4,
    )
    messages = [
        _user("hello"),
        _assistant("world", total_tokens=10_000),
    ]
    breakdown = build_context_breakdown(
        messages,
        None,
        config,
        prompt_chars={
            "system_prompt": 4_000,
            "memory_files": 800,
            "skills": 1_200,
        },
        tool_chars={
            "system_tools": 20_000,
            "mcp_tools": 4_000,
        },
    )
    assert breakdown.context_window_tokens == 95_000
    assert breakdown.threshold_tokens == 62_000
    assert breakdown.used_tokens == 10_000
    assert breakdown.used_tokens_source == "assistant_usage"
    categories = {item.id: item.tokens for item in breakdown.categories}
    assert categories["system_prompt"] == 1_000
    assert categories["system_tools"] == 5_000
    assert categories["memory_files"] == 200
    assert categories["skills"] == 300
    assert categories["mcp_tools"] == 1_000
    assert categories["messages"] == 2_500
    assert sum(
        tokens
        for category_id, tokens in categories.items()
        if category_id not in ("autocompact_buffer", "free_space")
    ) == breakdown.used_tokens
    assert breakdown.autocompact_buffer_tokens == 33_000
    assert breakdown.free_space_tokens == 52_000


def test_context_breakdown_estimate_mode_and_scaling() -> None:
    from ling_agent import build_context_breakdown
    from ling_agent.compaction import CompactionConfig

    config = CompactionConfig(
        window_nominal_tokens=100_000,
        chars_per_token=4,
    )
    estimated = build_context_breakdown(
        [_user("x" * 400), _assistant("ok", total_tokens=0)],
        None,
        config,
        prompt_chars={"system_prompt": 4_000},
        tool_chars={"system_tools": 20_000},
    )
    assert estimated.used_tokens_source == "estimate"
    assert estimated.used_tokens == (400 + 2) // 4 + 1_000 + 5_000
    categories = {item.id: item.tokens for item in estimated.categories}
    assert categories["messages"] == (400 + 2) // 4
    assert categories["system_prompt"] == 1_000
    assert categories["system_tools"] == 5_000

    scaled = build_context_breakdown(
        [_user("x" * 400), _assistant("ok", total_tokens=100)],
        None,
        config,
        prompt_chars={"system_prompt": 4_000},
        tool_chars={"system_tools": 20_000},
    )
    assert scaled.used_tokens == 100
    scaled_categories = {
        item.id: item.tokens for item in scaled.categories
    }
    assert scaled_categories.get("messages", 0) == 0
    assert sum(
        tokens
        for category_id, tokens in scaled_categories.items()
        if category_id not in ("autocompact_buffer", "free_space")
    ) == 100


def test_context_breakdown_validates_categories() -> None:
    from ling_agent import ContextBreakdown, ContextCategory

    category = ContextCategory(id="messages", name="Messages", tokens=10)
    breakdown = ContextBreakdown(
        context_window_tokens=1_000,
        used_tokens=10,
        used_tokens_source="estimate",
        used_tokens_estimated=True,
        threshold_tokens=1_024,
        autocompact_buffer_tokens=0,
        free_space_tokens=1_014,
        categories=(category,),
    )
    assert breakdown.to_dict()["categories"] == [
        {"id": "messages", "name": "Messages", "tokens": 10}
    ]
    for payload in (
        {"id": "", "name": "Messages", "tokens": 1},
        {"id": "messages", "name": "", "tokens": 1},
        {"id": "messages", "name": "Messages", "tokens": -1},
        {"id": "messages", "name": "Messages", "tokens": True},
    ):
        try:
            ContextCategory(**payload)
        except ValueError:
            continue
        raise AssertionError(f"Expected ValueError for {payload!r}")
