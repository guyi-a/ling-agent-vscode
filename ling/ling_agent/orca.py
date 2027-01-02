"""Orca host integration for packaged skills and chat visuals.

Orca invokes Ling as a custom ACP agent. The host strips some native-chat
variables from that launch and does not pass its packaged visual skill root.
The Ling CLI derives those values from Orca's own environment and passes them
to the sidecar; this module validates and exposes them to the agent runtime.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

ORCA_CHAT_SCRATCH_DIR_ENV = "ORCA_CHAT_SCRATCH_DIR"
ORCA_SKILLS_ROOT_ENV = "LING_ORCA_SKILLS_ROOT"
ORCA_VISUALS_SKILL_NAME = "orca-chat-visuals"


@dataclass(slots=True, frozen=True)
class OrcaVisualsContext:
    """Host-provided paths that make Orca chat visuals available."""

    skills_root: Path | None = None
    scratch_dir: Path | None = None

    @property
    def enabled(self) -> bool:
        return self.skills_root is not None and self.scratch_dir is not None


def orca_skills_root(
    env: Mapping[str, str] | None = None,
) -> Path | None:
    """Return the validated Orca packaged skills directory, if provided."""
    source = os.environ if env is None else env
    raw = source.get(ORCA_SKILLS_ROOT_ENV, "").strip()
    if not raw:
        return None
    try:
        root = Path(raw).expanduser().resolve()
    except (OSError, RuntimeError):
        return None
    return root if root.is_dir() else None


def orca_chat_scratch_dir(
    env: Mapping[str, str] | None = None,
    *,
    create: bool = False,
) -> Path | None:
    """Return this Orca chat's scratch directory.

    Only absolute paths are accepted. When ``create`` is true the directory
    is created with owner-only permissions if needed.
    """
    source = os.environ if env is None else env
    raw = source.get(ORCA_CHAT_SCRATCH_DIR_ENV, "").strip()
    if not raw:
        return None
    candidate = Path(raw).expanduser()
    if not candidate.is_absolute():
        return None
    try:
        resolved = candidate.resolve()
    except (OSError, RuntimeError):
        return None
    if resolved.parent == resolved:
        return None
    if create:
        try:
            resolved.mkdir(parents=True, exist_ok=True, mode=0o700)
        except OSError:
            return None
    return resolved if resolved.is_dir() else None


def orca_visuals_context(
    env: Mapping[str, str] | None = None,
    *,
    create_scratch: bool = False,
) -> OrcaVisualsContext:
    """Return the active Orca visual skill root and scratch directory."""
    skills_root = orca_skills_root(env)
    scratch_dir = orca_chat_scratch_dir(env, create=create_scratch)
    if skills_root is None or scratch_dir is None:
        return OrcaVisualsContext()
    skill_file = skills_root / ORCA_VISUALS_SKILL_NAME / "SKILL.md"
    if not skill_file.is_file():
        return OrcaVisualsContext()
    return OrcaVisualsContext(
        skills_root=skills_root,
        scratch_dir=scratch_dir,
    )


__all__ = [
    "ORCA_CHAT_SCRATCH_DIR_ENV",
    "ORCA_SKILLS_ROOT_ENV",
    "ORCA_VISUALS_SKILL_NAME",
    "OrcaVisualsContext",
    "orca_chat_scratch_dir",
    "orca_skills_root",
    "orca_visuals_context",
]
