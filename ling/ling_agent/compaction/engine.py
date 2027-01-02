"""Pure compaction decision, attempt reporting, and record creation."""

from __future__ import annotations

import inspect
import time
import uuid
from typing import Awaitable, Callable, Sequence

from ling_ai.types import UserMessage

from .config import CompactionConfig, threshold_tokens
from .estimate import estimate_tokens
from .prompt import wrap_summary
from .split import split
from .types import (
    CompactionAttempt,
    CompactionRecord,
    CompactionRow,
    MaybeCompactResult,
    SummarizeFn,
)


async def attempt_compaction(
    rows: Sequence[CompactionRow],
    active: CompactionRecord | None,
    config: CompactionConfig,
    summarize: SummarizeFn,
    *,
    force: bool = False,
    compaction_id: str | None = None,
    keep_last_user_turns: int | None = None,
    on_start: Callable[[str, int], Awaitable[None] | None] | None = None,
) -> CompactionAttempt:
    """Try one compaction and report skipped/failed states for manual callers."""
    if not rows:
        return CompactionAttempt(
            status="skipped",
            compaction_id=None,
            result=None,
            estimated_tokens=0,
            reason="empty",
        )
    if not force and not config.enabled:
        return CompactionAttempt(
            status="skipped",
            compaction_id=None,
            result=None,
            estimated_tokens=0,
            reason="disabled",
        )

    estimated = estimate_tokens(rows, active, config)
    if not force and estimated < threshold_tokens(config):
        return CompactionAttempt(
            status="skipped",
            compaction_id=None,
            result=None,
            estimated_tokens=estimated,
            reason="below_threshold",
        )

    keep_turns = (
        config.keep_last_user_turns
        if keep_last_user_turns is None
        else keep_last_user_turns
    )
    plan = split(rows, active, keep_turns)
    if plan is None:
        return CompactionAttempt(
            status="skipped",
            compaction_id=None,
            result=None,
            estimated_tokens=estimated,
            reason="nothing_to_compact",
        )

    resolved_id = compaction_id or uuid.uuid4().hex
    if on_start is not None:
        started = on_start(resolved_id, estimated)
        if inspect.isawaitable(started):
            await started

    try:
        summary = summarize(plan.folded, plan.prior_summary)
        if inspect.isawaitable(summary):
            summary = await summary
    except Exception as exc:
        return CompactionAttempt(
            status="failed",
            compaction_id=resolved_id,
            result=None,
            estimated_tokens=estimated,
            error=str(exc) or type(exc).__name__,
        )

    if not isinstance(summary, str) or not summary.strip():
        return CompactionAttempt(
            status="failed",
            compaction_id=resolved_id,
            result=None,
            estimated_tokens=estimated,
            error="Compaction summary was empty",
        )

    replaced_message_ids = tuple(
        dict.fromkeys(
            [
                *(active.replaced_message_ids if active is not None else ()),
                *(row.id for row in plan.folded),
            ]
        )
    )
    record = CompactionRecord(
        id=resolved_id,
        through_message_id=plan.through_message_id,
        summary=summary.strip(),
        replaced_message_ids=replaced_message_ids,
        replaced_count=len(replaced_message_ids),
        estimated_tokens=estimated,
    )
    return CompactionAttempt(
        status="completed",
        compaction_id=resolved_id,
        result=MaybeCompactResult(
            record=record,
            summary_message=UserMessage(
                content=wrap_summary(record.id, record.summary),
                timestamp=int(time.time() * 1000),
            ),
        ),
        estimated_tokens=estimated,
    )


async def maybe_compact(
    rows: Sequence[CompactionRow],
    active: CompactionRecord | None,
    config: CompactionConfig,
    summarize: SummarizeFn,
) -> MaybeCompactResult | None:
    attempt = await attempt_compaction(rows, active, config, summarize)
    return attempt.result


__all__ = ["attempt_compaction", "maybe_compact"]
