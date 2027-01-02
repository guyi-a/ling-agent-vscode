"""Rough token estimate for compaction decisions."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal, Sequence, TypeAlias

from .config import CompactionConfig, chars_per_token
from .types import CompactionRecord, CompactionRow

_IMAGE_MARKER = re.compile(r"\[image:\s*[^\]]+\]")
_IMAGE_TOKENS = 384

UsageEstimateSource: TypeAlias = Literal["assistant_usage", "estimate"]


@dataclass(slots=True, frozen=True)
class TokenUsageEstimate:
    tokens: int
    source: UsageEstimateSource
    estimated: bool


def active_rows(
    rows: Sequence[CompactionRow],
    active: CompactionRecord | None,
) -> list[CompactionRow]:
    if active is None:
        return list(rows)

    for index, row in enumerate(rows):
        if row.id == active.through_message_id:
            return list(rows[index + 1 :])
    return list(rows)


def estimate_usage(
    rows: Sequence[CompactionRow],
    active: CompactionRecord | None,
    config: CompactionConfig,
) -> TokenUsageEstimate:
    scope = active_rows(rows, active)
    cpt = chars_per_token(config)

    anchor_index = -1
    for index in range(len(scope) - 1, -1, -1):
        tokens = scope[index].total_tokens
        if tokens is not None and tokens > 0:
            anchor_index = index
            break

    if anchor_index >= 0:
        anchor = scope[anchor_index]
        assert anchor.total_tokens is not None
        tail = scope[anchor_index + 1 :]
        return TokenUsageEstimate(
            tokens=max(0, anchor.total_tokens + _rough_tokens(tail, cpt)),
            source="assistant_usage",
            estimated=bool(tail),
        )

    total = _rough_tokens(scope, cpt)
    if active is not None and active.summary:
        total += len(active.summary) // cpt
    return TokenUsageEstimate(
        tokens=max(0, total),
        source="estimate",
        estimated=True,
    )


def estimate_tokens(
    rows: Sequence[CompactionRow],
    active: CompactionRecord | None,
    config: CompactionConfig,
) -> int:
    return estimate_usage(rows, active, config).tokens


def _rough_tokens(rows: Sequence[CompactionRow], cpt: int) -> int:
    chars = 0
    image_tokens = 0
    for row in rows:
        chars += len(row.content) + len(row.reasoning) + len(row.tool_calls)
        image_tokens += len(_IMAGE_MARKER.findall(row.content)) * _IMAGE_TOKENS
    return chars // cpt + image_tokens


__all__ = [
    "TokenUsageEstimate",
    "UsageEstimateSource",
    "active_rows",
    "estimate_tokens",
    "estimate_usage",
]
