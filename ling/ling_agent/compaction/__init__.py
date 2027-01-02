"""Context compaction primitives for the coding-agent harness."""

from .config import (
    CompactionConfig,
    chars_per_token,
    effective_window_tokens,
    threshold_tokens,
)
from .engine import attempt_compaction, maybe_compact
from .estimate import (
    TokenUsageEstimate,
    UsageEstimateSource,
    active_rows,
    estimate_tokens,
    estimate_usage,
)
from .project import project_model_messages
from .prompt import (
    summary_instructions,
    trigger_prompt,
    wrap_prior_summary,
    wrap_summary,
)
from .rows import rows_from_messages
from .split import split
from .summarizer import (
    SummarizeChatMessage,
    build_summarizer_messages,
    truncate_text,
)
from .types import (
    CompactionAttempt,
    CompactionOutcome,
    CompactionPlan,
    CompactionRecord,
    CompactionRow,
    MaybeCompactResult,
    SummarizeFn,
)

__all__ = [
    "CompactionAttempt",
    "CompactionConfig",
    "CompactionOutcome",
    "CompactionPlan",
    "CompactionRecord",
    "CompactionRow",
    "MaybeCompactResult",
    "SummarizeChatMessage",
    "SummarizeFn",
    "TokenUsageEstimate",
    "UsageEstimateSource",
    "active_rows",
    "attempt_compaction",
    "build_summarizer_messages",
    "chars_per_token",
    "effective_window_tokens",
    "estimate_tokens",
    "estimate_usage",
    "maybe_compact",
    "project_model_messages",
    "rows_from_messages",
    "split",
    "summary_instructions",
    "threshold_tokens",
    "trigger_prompt",
    "truncate_text",
    "wrap_prior_summary",
    "wrap_summary",
]
