"""Sanitized environments for external tool subprocesses."""

from __future__ import annotations

import os
from typing import Mapping

# Model and embedding credentials stay inside the sidecar/LLM adapters. Tool
# subprocesses and MCP servers must not inherit them from the sidecar process.
CREDENTIAL_ENV_NAMES = frozenset(
    {
        "LING_API_KEY",
        "LING_API_HEADERS",
        "LING_EMBEDDING_API_KEY",
        "LING_WEB_API_KEY",
        "DEEPSEEK_API_KEY",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_MODEL",
    }
)


def safe_subprocess_env(
    *,
    base: Mapping[str, str] | None = None,
    overrides: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Copy the environment and remove model/provider credentials.

    Non-credential variables such as PATH, proxy settings, locale and build
    tool configuration stay intact. Callers may layer explicit overrides after
    filtering (for example MCP server.env or helper-specific flags).
    """
    env = dict(os.environ if base is None else base)
    for name in CREDENTIAL_ENV_NAMES:
        env.pop(name, None)
    if overrides:
        env.update(overrides)
    return env


__all__ = ["CREDENTIAL_ENV_NAMES", "safe_subprocess_env"]
