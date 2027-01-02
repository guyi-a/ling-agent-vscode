"""Context window usage and compaction status for one session."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal, Mapping, Sequence, TypeAlias

from ling_ai.types import Message

from .compaction import (
    CompactionConfig,
    CompactionRecord,
    chars_per_token,
    effective_window_tokens,
    estimate_usage,
    rows_from_messages,
    threshold_tokens as compaction_threshold_tokens,
)

ContextUsageSource: TypeAlias = Literal["assistant_usage", "estimate"]
CompactionUsageState: TypeAlias = Literal["none", "compacted"]


def _non_negative_int(name: str, value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{name} must be a non-negative integer")
    return value


@dataclass(slots=True, frozen=True)
class ContextCompactionUsage:
    active: bool
    state: CompactionUsageState
    compaction_id: str | None
    replaced_count: int
    estimated_before_tokens: int | None
    summary_tokens: int

    def __post_init__(self) -> None:
        if not isinstance(self.active, bool):
            raise ValueError("compaction.active must be a boolean")
        if self.state not in ("none", "compacted"):
            raise ValueError("compaction.state must be 'none' or 'compacted'")
        if self.active != (self.state == "compacted"):
            raise ValueError(
                "compaction.active must match compaction.state"
            )
        if self.compaction_id is not None and (
            not isinstance(self.compaction_id, str)
            or not self.compaction_id
        ):
            raise ValueError(
                "compaction.compaction_id must be a non-empty string or None"
            )
        if self.active and self.compaction_id is None:
            raise ValueError(
                "active compaction requires compaction.compaction_id"
            )
        if not self.active and self.compaction_id is not None:
            raise ValueError(
                "inactive compaction must not have compaction.compaction_id"
            )
        _non_negative_int("compaction.replaced_count", self.replaced_count)
        if self.estimated_before_tokens is not None:
            _non_negative_int(
                "compaction.estimated_before_tokens",
                self.estimated_before_tokens,
            )
            if not self.active:
                raise ValueError(
                    "inactive compaction must not have "
                    "compaction.estimated_before_tokens"
                )
        elif self.active:
            raise ValueError(
                "active compaction requires "
                "compaction.estimated_before_tokens"
            )
        _non_negative_int("compaction.summary_tokens", self.summary_tokens)

    def to_dict(self) -> dict[str, Any]:
        return {
            "active": self.active,
            "state": self.state,
            "compactionId": self.compaction_id,
            "replacedCount": self.replaced_count,
            "estimatedBeforeTokens": self.estimated_before_tokens,
            "summaryTokens": self.summary_tokens,
        }


@dataclass(slots=True, frozen=True)
class ContextUsage:
    context_window_tokens: int
    used_tokens: int
    used_tokens_source: ContextUsageSource
    used_tokens_estimated: bool
    threshold_tokens: int
    compaction: ContextCompactionUsage

    def __post_init__(self) -> None:
        _non_negative_int(
            "context_window_tokens",
            self.context_window_tokens,
        )
        _non_negative_int("used_tokens", self.used_tokens)
        if self.used_tokens_source not in ("assistant_usage", "estimate"):
            raise ValueError(
                "used_tokens_source must be 'assistant_usage' or 'estimate'"
            )
        if not isinstance(self.used_tokens_estimated, bool):
            raise ValueError("used_tokens_estimated must be a boolean")
        _non_negative_int("threshold_tokens", self.threshold_tokens)
        if not isinstance(self.compaction, ContextCompactionUsage):
            raise ValueError(
                "compaction must be a ContextCompactionUsage"
            )

    def to_dict(self) -> dict[str, Any]:
        return {
            "contextWindowTokens": self.context_window_tokens,
            "usedTokens": self.used_tokens,
            "usedTokensSource": self.used_tokens_source,
            "usedTokensEstimated": self.used_tokens_estimated,
            "thresholdTokens": self.threshold_tokens,
            "compaction": self.compaction.to_dict(),
        }


@dataclass(slots=True, frozen=True)
class ContextCategory:
    id: str
    name: str
    tokens: int

    def __post_init__(self) -> None:
        if not isinstance(self.id, str) or not self.id:
            raise ValueError("category.id must be a non-empty string")
        if not isinstance(self.name, str) or not self.name:
            raise ValueError("category.name must be a non-empty string")
        _non_negative_int("category.tokens", self.tokens)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "tokens": self.tokens,
        }


@dataclass(slots=True, frozen=True)
class ContextBreakdown:
    context_window_tokens: int
    used_tokens: int
    used_tokens_source: ContextUsageSource
    used_tokens_estimated: bool
    threshold_tokens: int
    autocompact_buffer_tokens: int
    free_space_tokens: int
    categories: tuple[ContextCategory, ...]

    def __post_init__(self) -> None:
        for name, value in (
            ("context_window_tokens", self.context_window_tokens),
            ("used_tokens", self.used_tokens),
            ("threshold_tokens", self.threshold_tokens),
            (
                "autocompact_buffer_tokens",
                self.autocompact_buffer_tokens,
            ),
            ("free_space_tokens", self.free_space_tokens),
        ):
            _non_negative_int(name, value)
        if self.used_tokens_source not in ("assistant_usage", "estimate"):
            raise ValueError(
                "used_tokens_source must be 'assistant_usage' or 'estimate'"
            )
        if not isinstance(self.used_tokens_estimated, bool):
            raise ValueError("used_tokens_estimated must be a boolean")
        if not isinstance(self.categories, tuple):
            raise ValueError("categories must be a tuple")
        if not all(
            isinstance(category, ContextCategory)
            for category in self.categories
        ):
            raise ValueError(
                "categories must contain ContextCategory items"
            )
        ids = [category.id for category in self.categories]
        if len(ids) != len(set(ids)):
            raise ValueError("category ids must be unique")

    def to_dict(self) -> dict[str, Any]:
        return {
            "contextWindowTokens": self.context_window_tokens,
            "usedTokens": self.used_tokens,
            "usedTokensSource": self.used_tokens_source,
            "usedTokensEstimated": self.used_tokens_estimated,
            "thresholdTokens": self.threshold_tokens,
            "autocompactBufferTokens": self.autocompact_buffer_tokens,
            "freeSpaceTokens": self.free_space_tokens,
            "categories": [
                category.to_dict() for category in self.categories
            ],
        }


_CATEGORY_NAMES: tuple[tuple[str, str], ...] = (
    ("messages", "Messages"),
    ("system_prompt", "System prompt"),
    ("system_tools", "System tools"),
    ("memory_files", "Memory files"),
    ("skills", "Skills"),
    ("mcp_tools", "MCP tools"),
    ("mcp_instructions", "MCP instructions"),
    ("custom_agents", "Custom agents"),
)


def _scaled_tokens(
    values: Mapping[str, int],
    total: int,
) -> dict[str, int]:
    positive = {
        key: max(0, int(value))
        for key, value in values.items()
    }
    if total <= 0:
        return {key: 0 for key in positive}
    current = sum(positive.values())
    if current <= 0:
        return {key: 0 for key in positive}
    scaled = {
        key: (value * total) // current
        for key, value in positive.items()
    }
    remainder = total - sum(scaled.values())
    if remainder > 0:
        largest = max(positive, key=lambda key: positive[key])
        scaled[largest] += remainder
    return scaled


def build_context_breakdown(
    messages: Sequence[Message],
    active_compaction: CompactionRecord | None,
    config: CompactionConfig,
    *,
    prompt_chars: Mapping[str, int] | None = None,
    tool_chars: Mapping[str, int] | None = None,
) -> ContextBreakdown:
    """Build a Claude-Code-style context breakdown from estimates and usage."""
    usage = build_context_usage(messages, active_compaction, config)
    cpt = chars_per_token(config)
    prompt = prompt_chars or {}
    tools = tool_chars or {}

    overhead = {
        "system_prompt": max(0, int(prompt.get("system_prompt", 0))) // cpt,
        "system_tools": max(0, int(tools.get("system_tools", 0))) // cpt,
        "memory_files": max(0, int(prompt.get("memory_files", 0))) // cpt,
        "skills": max(0, int(prompt.get("skills", 0))) // cpt,
        "mcp_tools": max(0, int(tools.get("mcp_tools", 0))) // cpt,
        "mcp_instructions": 0,
        "custom_agents": 0,
    }
    overhead_sum = sum(overhead.values())
    if usage.used_tokens_source == "assistant_usage":
        used_tokens = usage.used_tokens
        if overhead_sum > used_tokens:
            overhead = _scaled_tokens(overhead, used_tokens)
            messages_tokens = 0
        else:
            messages_tokens = max(0, used_tokens - overhead_sum)
    else:
        messages_tokens = usage.used_tokens
        used_tokens = messages_tokens + overhead_sum

    by_id = {"messages": messages_tokens, **overhead}
    categories = [
        ContextCategory(id=category_id, name=name, tokens=by_id[category_id])
        for category_id, name in _CATEGORY_NAMES
        if by_id.get(category_id, 0) > 0
    ]
    buffer_tokens = max(0, config.buffer_tokens)
    if buffer_tokens > 0:
        categories.append(
            ContextCategory(
                id="autocompact_buffer",
                name="Autocompact buffer",
                tokens=buffer_tokens,
            )
        )
    threshold = usage.threshold_tokens
    free_space = max(0, threshold - used_tokens)
    if free_space > 0:
        categories.append(
            ContextCategory(
                id="free_space",
                name="Free space",
                tokens=free_space,
            )
        )
    return ContextBreakdown(
        context_window_tokens=usage.context_window_tokens,
        used_tokens=used_tokens,
        used_tokens_source=usage.used_tokens_source,
        used_tokens_estimated=usage.used_tokens_estimated,
        threshold_tokens=threshold,
        autocompact_buffer_tokens=buffer_tokens,
        free_space_tokens=free_space,
        categories=tuple(categories),
    )


def build_context_usage(
    messages: Sequence[Message],
    active_compaction: CompactionRecord | None,
    config: CompactionConfig,
) -> ContextUsage:
    """Return the current window, used tokens, and compaction state."""
    rows = rows_from_messages(messages)
    estimate = estimate_usage(rows, active_compaction, config)
    cpt = chars_per_token(config)
    if active_compaction is not None:
        summary_tokens = max(0, len(active_compaction.summary) // cpt)
        compaction = ContextCompactionUsage(
            active=True,
            state="compacted",
            compaction_id=active_compaction.id,
            replaced_count=max(0, active_compaction.replaced_count),
            estimated_before_tokens=max(
                0,
                active_compaction.estimated_tokens,
            ),
            summary_tokens=summary_tokens,
        )
    else:
        compaction = ContextCompactionUsage(
            active=False,
            state="none",
            compaction_id=None,
            replaced_count=0,
            estimated_before_tokens=None,
            summary_tokens=0,
        )
    return ContextUsage(
        context_window_tokens=effective_window_tokens(config),
        used_tokens=max(0, estimate.tokens),
        used_tokens_source=estimate.source,
        used_tokens_estimated=estimate.estimated,
        threshold_tokens=compaction_threshold_tokens(config),
        compaction=compaction,
    )


__all__ = [
    "CompactionUsageState",
    "ContextBreakdown",
    "ContextCategory",
    "ContextCompactionUsage",
    "ContextUsage",
    "ContextUsageSource",
    "build_context_breakdown",
    "build_context_usage",
]
