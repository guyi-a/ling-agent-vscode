"""Skill discovery, frontmatter parsing, and prompt formatting."""

from __future__ import annotations

import fnmatch
import os
import re
import shlex
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

from .orca import ORCA_VISUALS_SKILL_NAME, orca_visuals_context

SKILL_FILE = "SKILL.md"
SOURCE_LING = "ling"
ORCA_REPLACED_SKILLS = frozenset({"browser-bridge", "computer-use"})
CLAUDE_SKILLS_ENV = "LING_CLAUDE_SKILLS"
GLOBAL_SKILLS_ALLOW_ENV = "LING_GLOBAL_SKILLS_ALLOW"
GLOBAL_SKILLS_DENY_ENV = "LING_GLOBAL_SKILLS_DENY"
_NAME_PATTERN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_KNOWN_FIELDS = (
    "name",
    "description",
    "source",
    "disable-model-invocation",
    "user-invocable",
    "argument-hint",
    "allowed-tools",
)
_LIST_FIELDS = frozenset({"allowed-tools"})
_BLOCK_SCALAR_MARKERS = (">", ">-", ">+", "|", "|-", "|+")
_TRUE_VALUES = frozenset({"true", "yes", "1", "on"})
_FALSE_VALUES = frozenset({"false", "no", "0", "off"})
MAX_ARGUMENT_HINT_CHARS = 120
MAX_PROMPT_SKILLS = 64
MAX_PROMPT_SKILL_DESCRIPTION_CHARS = 240
MAX_PROMPT_SKILL_INDEX_CHARS = 12_000
RESERVED_SKILL_COMMAND_NAMES = frozenset(
    {
        "clear",
        "compact",
        "new",
        "mcp",
        "model",
        "effort",
        "rename",
        "name",
        "title",
        "context",
        "plan",
    }
)
_SKILL_PLACEHOLDER = re.compile(
    r"\$(?:\{ARGUMENTS\}|ARGUMENTS|\{([1-9]\d*)\}|([1-9]\d*))"
)
_SLASH_SKILL = re.compile(r"^\s*/([^\s/]+)(?:\s+([\s\S]*))?$")


@dataclass(slots=True, frozen=True)
class Skill:
    name: str
    description: str
    body: str
    dir_path: Path
    disable_model_invocation: bool = False
    source: str | None = None
    user_invocable: bool = True
    argument_hint: str | None = None
    allowed_tools: tuple[str, ...] = ()


@dataclass(slots=True, frozen=True)
class SkillLoadResult:
    skills: tuple[Skill, ...]
    diagnostics: tuple[str, ...]
    roots: tuple[Path, ...] = ()


def workspace_skills_root(workspace_root: str | Path) -> Path:
    return Path(workspace_root) / ".agents" / "skills"


def global_skills_root() -> Path:
    override = os.environ.get("LING_GLOBAL_SKILLS_ROOT", "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".agents" / "skills"


def workspace_claude_skills_root(workspace_root: str | Path) -> Path:
    return Path(workspace_root) / ".claude" / "skills"


def global_claude_skills_root() -> Path:
    return Path.home() / ".claude" / "skills"


def claude_skills_enabled() -> bool:
    value = os.environ.get(CLAUDE_SKILLS_ENV, "").strip().lower()
    return value in ("1", "true", "yes", "on")


def skill_available_on_surface(name: str, surface: str) -> bool:
    """Whether a skill is exposed for the current client surface.

    In Orca, browser and desktop work belongs to Orca's own CLI skills
    (``orca-cli`` and ``orca-computer-use``); Ling's self-owned browser and
    computer-use skills are reserved for VS Code, TUI, and generic ACP clients.
    Orca's packaged chat visual skill is only exposed when the host supplied
    both its skill root and the chat scratch directory.
    """
    if name == ORCA_VISUALS_SKILL_NAME:
        return surface == "orca" and orca_visuals_context().enabled
    return not (surface == "orca" and name in ORCA_REPLACED_SKILLS)


def _value_patterns(name: str) -> tuple[str, ...]:
    raw = os.environ.get(name, "")
    return tuple(
        part.strip()
        for part in re.split(r"[,;\n]+", raw)
        if part.strip()
    )


def _matches_any(name: str, patterns: tuple[str, ...]) -> bool:
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in patterns)


def _global_skill_allowed(name: str) -> bool:
    allow = _value_patterns(GLOBAL_SKILLS_ALLOW_ENV)
    deny = _value_patterns(GLOBAL_SKILLS_DENY_ENV)
    if allow and not _matches_any(name, allow):
        return False
    if deny and _matches_any(name, deny):
        return False
    return True


def _filter_global_skills(skills: dict[str, Skill]) -> dict[str, Skill]:
    return {
        name: skill
        for name, skill in skills.items()
        if _global_skill_allowed(name)
    }


def load_skills(
    builtin_root: str | Path | None,
    workspace_root: str | Path,
    *,
    orca_root: str | Path | None = None,
    global_root: str | Path | None = None,
    include_claude: bool | None = None,
    global_claude_root: str | Path | None = None,
    workspace_claude_root: str | Path | None = None,
) -> SkillLoadResult:
    """Load skills with builtin > Orca packaged > global > workspace precedence.

    Bundled skills are trusted and cannot be shadowed by a same-name skill
    from the global library or the workspace. Orca packaged skills are host
    resources and likewise take precedence over shared global and workspace
    skills. Global entries tagged ``source: ling`` are managed mirrors of the
    bundled skills and are not loaded separately.

    ``~/.agents/skills`` is shared with other agents. Global allow/deny
    environment filters (``LING_GLOBAL_SKILLS_ALLOW`` /
    ``LING_GLOBAL_SKILLS_DENY``) select which shared entries Ling loads.
    ``.claude/skills`` is an explicit opt-in fallback via
    ``LING_CLAUDE_SKILLS=1``. Existing scope precedence is preserved:
    builtin > global > workspace; within each scope ``.agents`` beats
    ``.claude``.
    """
    diagnostics: list[str] = []
    use_claude = (
        claude_skills_enabled()
        if include_claude is None
        else include_claude
    )
    global_claude_path = (
        Path(global_claude_root)
        if global_claude_root is not None
        else global_claude_skills_root()
    )
    workspace_claude_path = (
        Path(workspace_claude_root)
        if workspace_claude_root is not None
        else workspace_claude_skills_root(workspace_root)
    )

    roots: list[Path] = []
    if builtin_root is not None:
        roots.append(Path(builtin_root))
    if orca_root is not None:
        roots.append(Path(orca_root))
    if global_root is not None:
        roots.append(Path(global_root))
    if use_claude:
        roots.append(global_claude_path)
    roots.append(workspace_skills_root(workspace_root))
    if use_claude:
        roots.append(workspace_claude_path)

    builtin = (
        _load_root(Path(builtin_root), diagnostics)
        if builtin_root is not None
        else {}
    )
    orca_skills = (
        _load_root(Path(orca_root), diagnostics)
        if orca_root is not None
        else {}
    )
    global_skills = (
        _filter_global_skills(
            _load_root(Path(global_root), diagnostics)
        )
        if global_root is not None
        else {}
    )
    global_claude_skills = (
        _filter_global_skills(
            _load_root(global_claude_path, diagnostics)
        )
        if use_claude
        else {}
    )
    workspace = _load_root(workspace_skills_root(workspace_root), diagnostics)
    workspace_claude = (
        _load_root(workspace_claude_path, diagnostics)
        if use_claude
        else {}
    )

    merged = dict(builtin)
    for name, skill in orca_skills.items():
        merged.setdefault(name, skill)
    for name, skill in global_skills.items():
        if skill.source == SOURCE_LING:
            continue
        merged.setdefault(name, skill)
    for source in (
        global_claude_skills,
        workspace,
        workspace_claude,
    ):
        for name, skill in source.items():
            merged.setdefault(name, skill)

    return SkillLoadResult(
        skills=tuple(merged[name] for name in sorted(merged)),
        diagnostics=tuple(diagnostics),
        roots=tuple(roots),
    )


def format_skills_index(
    skills: Sequence[Skill],
    *,
    max_skills: int = MAX_PROMPT_SKILLS,
    max_description_chars: int = MAX_PROMPT_SKILL_DESCRIPTION_CHARS,
    max_chars: int = MAX_PROMPT_SKILL_INDEX_CHARS,
    stats: dict[str, int] | None = None,
) -> str:
    visible = sorted(
        (
            skill
            for skill in skills
            if not skill.disable_model_invocation
        ),
        key=lambda skill: skill.name,
    )
    if stats is not None:
        stats.update(
            {
                "total": len(visible),
                "included": 0,
                "omitted": len(visible),
                "description_truncated": 0,
                "max_chars": max(1, max_chars),
            }
        )
    if not visible:
        return ""
    if max_skills < 1 or max_description_chars < 1 or max_chars < 1:
        return ""

    lines = [
        "## Skills",
        "",
        "Task-specific playbooks are available. When a request matches one "
        "of the descriptions below, call `load_skill` first and follow the "
        "playbook.",
        "",
    ]
    header = "\n".join(lines)
    body_lines: list[str] = []
    current_chars = len(header)
    truncated_descriptions = 0
    for skill in visible[:max_skills]:
        description = " ".join(skill.description.split())
        truncated = False
        if len(description) > max_description_chars:
            description = (
                description[: max_description_chars - 1].rstrip() + "…"
            )
            truncated = True
        line = f"- **{skill.name}** — {description}"
        added = len(line) + 1
        if current_chars + added > max_chars:
            break
        body_lines.append(line)
        current_chars += added
        if truncated:
            truncated_descriptions += 1
    if stats is not None:
        stats.update(
            {
                "included": len(body_lines),
                "omitted": max(0, len(visible) - len(body_lines)),
                "description_truncated": truncated_descriptions,
            }
        )
    if not body_lines:
        return ""
    return "\n".join([*lines, *body_lines])


def read_skill_source(skill_file: str | Path) -> str | None:
    """Return the ``source`` frontmatter value for a SKILL.md file."""
    path = Path(skill_file)
    try:
        frontmatter, _ = _parse_frontmatter(
            path.read_text(encoding="utf-8")
        )
    except (OSError, UnicodeError):
        return None
    return (frontmatter.get("source") or "").strip() or None


def _load_root(root: Path, diagnostics: list[str]) -> dict[str, Skill]:
    skills: dict[str, Skill] = {}
    if not root.is_dir():
        return skills

    for entry in sorted(root.iterdir(), key=lambda item: item.name):
        if entry.name.startswith(".") or not entry.is_dir():
            continue
        skill_file = entry / SKILL_FILE
        if not skill_file.is_file():
            continue
        try:
            skill = _load_skill(entry, skill_file, diagnostics)
        except (OSError, UnicodeError) as exc:
            diagnostics.append(f"{skill_file}: {exc}")
            continue
        if skill is not None:
            skills[skill.name] = skill
    return skills


def _load_skill(
    dir_path: Path,
    skill_file: Path,
    diagnostics: list[str],
) -> Skill | None:
    frontmatter, body = _parse_frontmatter(
        skill_file.read_text(encoding="utf-8")
    )
    raw_name = frontmatter.get("name") or dir_path.name
    name = raw_name.strip()
    description = (frontmatter.get("description") or "").strip()

    if name != dir_path.name:
        diagnostics.append(
            f"{skill_file}: name '{name}' must match directory "
            f"'{dir_path.name}'"
        )
        return None
    if len(name) > 64 or not _NAME_PATTERN.match(name):
        diagnostics.append(
            f"{skill_file}: invalid skill name '{name}'"
        )
        return None
    if not description:
        diagnostics.append(f"{skill_file}: description is required")
        return None
    if len(description) > 1024:
        diagnostics.append(
            f"{skill_file}: description exceeds 1024 characters"
        )
        return None

    try:
        disable_model_invocation = _parse_bool_field(
            frontmatter,
            "disable-model-invocation",
            default=False,
        )
        user_invocable = _parse_bool_field(
            frontmatter,
            "user-invocable",
            default=True,
        )
        allowed_tools = _parse_allowed_tools(
            frontmatter.get("allowed-tools", "")
        )
    except ValueError as exc:
        diagnostics.append(f"{skill_file}: {exc}")
        return None
    argument_hint = _normalize_argument_hint(
        frontmatter.get("argument-hint", "")
    )
    source = (frontmatter.get("source") or "").strip() or None
    return Skill(
        name=name,
        description=description,
        body=body,
        dir_path=dir_path.resolve(),
        disable_model_invocation=disable_model_invocation,
        source=source,
        user_invocable=user_invocable,
        argument_hint=argument_hint,
        allowed_tools=allowed_tools,
    )


def _parse_bool_field(
    frontmatter: dict[str, str],
    key: str,
    *,
    default: bool,
) -> bool:
    raw = frontmatter.get(key)
    if raw is None or not raw.strip():
        return default
    value = raw.strip().lower()
    if value in _TRUE_VALUES:
        return True
    if value in _FALSE_VALUES:
        return False
    raise ValueError(f"invalid boolean for {key}: {raw!r}")


def _normalize_argument_hint(raw: str) -> str | None:
    hint = " ".join(raw.split()).strip()
    if not hint:
        return None
    if len(hint) > MAX_ARGUMENT_HINT_CHARS:
        hint = hint[: MAX_ARGUMENT_HINT_CHARS - 1].rstrip() + "…"
    return hint


def _parse_allowed_tools(raw: str) -> tuple[str, ...]:
    text = raw.strip()
    if not text:
        return ()
    flow_list = text.startswith("[") and text.endswith("]")
    if flow_list:
        text = text[1:-1]
    items: list[str] = []
    current: list[str] = []
    depth = 0
    quote: str | None = None
    escaped = False

    def flush() -> None:
        value = _unquote("".join(current).strip())
        current.clear()
        if value:
            items.append(value)

    for char in text:
        if quote is not None:
            current.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
            continue
        if char in ("'", '"'):
            quote = char
            current.append(char)
            continue
        if char in "([{":
            depth += 1
            current.append(char)
            continue
        if char in ")]}":
            depth -= 1
            if depth < 0:
                raise ValueError("unbalanced brackets in allowed-tools")
            current.append(char)
            continue
        if depth == 0 and char in (",", "\n"):
            flush()
            continue
        current.append(char)
    if quote is not None:
        raise ValueError("unterminated quote in allowed-tools")
    if depth != 0:
        raise ValueError("unbalanced brackets in allowed-tools")
    flush()
    if not items and not (flow_list and not text.strip()):
        raise ValueError("allowed-tools must contain tool names")
    return tuple(dict.fromkeys(items))


def _parse_frontmatter(text: str) -> tuple[dict[str, str], str]:
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if not normalized.startswith("---\n"):
        return {}, normalized.strip()

    closing = normalized.find("\n---", 4)
    if closing == -1:
        return {}, normalized.strip()

    lines = normalized[4:closing].split("\n")
    frontmatter: dict[str, str] = {}
    index = 0
    while index < len(lines):
        raw = lines[index]
        index += 1
        if (
            not raw
            or raw[0] in (" ", "\t")
            or raw.lstrip().startswith("#")
            or ":" not in raw
        ):
            continue
        key, value = raw.split(":", 1)
        key = key.strip()
        if key not in _KNOWN_FIELDS:
            continue
        value = value.strip()
        if key in _LIST_FIELDS and not value:
            items, index = _read_list_block(lines, index)
            frontmatter[key] = "\n".join(items)
            continue
        if value in _BLOCK_SCALAR_MARKERS:
            block, index = _read_block(lines, index)
            frontmatter[key] = _fold_block(
                block,
                literal=value.startswith("|"),
            )
        elif _needs_continuation(value):
            parts = [value]
            while index < len(lines):
                parts.append(lines[index].strip())
                index += 1
                if _quote_closed(" ".join(parts)):
                    break
            frontmatter[key] = _unquote(" ".join(parts))
        else:
            if value and value[0] not in ("'", '"'):
                continuation, index = _read_plain_continuation(lines, index)
                if continuation:
                    value = " ".join([value, *continuation])
            frontmatter[key] = _unquote(value)

    body = normalized[closing + 4 :].lstrip("\n").strip()
    return frontmatter, body


def _read_list_block(
    lines: list[str],
    index: int,
) -> tuple[list[str], int]:
    items: list[str] = []
    while index < len(lines):
        raw = lines[index]
        if not raw.strip():
            index += 1
            continue
        if raw[0] not in (" ", "\t"):
            break
        stripped = raw.strip()
        if stripped.startswith("-") and (
            len(stripped) == 1 or stripped[1].isspace()
        ):
            value = stripped[1:].strip()
            if value:
                items.append(value)
        index += 1
    return items, index


def _read_plain_continuation(
    lines: list[str],
    index: int,
) -> tuple[list[str], int]:
    parts: list[str] = []
    while index < len(lines):
        raw = lines[index]
        if not raw.strip():
            break
        if raw[0] not in (" ", "\t"):
            break
        parts.append(raw.strip())
        index += 1
    return parts, index


def _read_block(
    lines: list[str],
    index: int,
) -> tuple[list[str], int]:
    block: list[str] = []
    while index < len(lines):
        line = lines[index]
        if line and not line[0].isspace():
            break
        block.append(line)
        index += 1
    return block, index


def _fold_block(block: list[str], *, literal: bool) -> str:
    while block and not block[0].strip():
        block.pop(0)
    while block and not block[-1].strip():
        block.pop()
    if not block:
        return ""
    indent = len(block[0]) - len(block[0].lstrip())
    stripped = [
        line[indent:] if len(line) >= indent else line
        for line in block
    ]
    if literal:
        return "\n".join(stripped).strip()
    return " ".join(
        part.strip() for part in stripped if part.strip()
    )


def _needs_continuation(value: str) -> bool:
    return (
        len(value) >= 1
        and value[0] in ("'", '"')
        and not _quote_closed(value)
    )


def _quote_closed(value: str) -> bool:
    return (
        len(value) >= 2
        and value[-1] == value[0]
        and value[0] in ("'", '"')
    )


def _unquote(value: str) -> str:
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        return value[1:-1]
    return value


def _split_skill_arguments(args: str) -> tuple[str, ...]:
    try:
        return tuple(shlex.split(args, posix=True))
    except ValueError:
        return tuple(args.split())


def _substitute_skill_arguments(body: str, args: str) -> tuple[str, bool]:
    substituted = False

    def replace(match: re.Match[str]) -> str:
        nonlocal substituted
        substituted = True
        token = match.group(0)
        if "ARGUMENTS" in token:
            return args
        index = int(match.group(1) or match.group(2) or "0")
        positional = _split_skill_arguments(args)
        return positional[index - 1] if index <= len(positional) else ""

    replaced = _SKILL_PLACEHOLDER.sub(replace, body)
    return replaced, substituted


def format_skill_prompt(
    skill: Skill,
    args: str,
    *,
    max_body_chars: int = 50_000,
) -> str:
    body = skill.body
    truncated = len(body) > max_body_chars
    if truncated:
        body = body[:max_body_chars] + "\n\n[truncated]"
    body, substituted = _substitute_skill_arguments(body, args)
    lines = [f"The user invoked the skill `{skill.name}`."]
    if skill.description:
        lines.append(f"Description: {skill.description}")
    lines.append(f"Skill path: {skill.dir_path}")
    scripts_path = skill.dir_path / "scripts"
    if scripts_path.is_dir():
        lines.append(f"Scripts path: {scripts_path}")
    if skill.allowed_tools:
        lines.append(f"Allowed tools: {', '.join(skill.allowed_tools)}")
    if not substituted:
        lines.extend(
            [
                "",
                "User arguments:",
                args or "(none)",
            ]
        )
    lines.extend(
        [
            "",
            "Skill instructions:",
            body,
        ]
    )
    if truncated:
        lines.extend(["", "[skill body truncated]"])
    return "\n".join(lines)


def expand_skill_command(
    text: str,
    skills: Sequence[Skill],
    *,
    reserved_names: Sequence[str] = tuple(RESERVED_SKILL_COMMAND_NAMES),
    max_body_chars: int = 50_000,
) -> tuple[str, Skill | None]:
    """Expand a leading manual ``/skill-name args`` command when one matches."""
    match = _SLASH_SKILL.match(text)
    if not match:
        return text, None
    name = match.group(1) or ""
    args = (match.group(2) or "").strip()
    if name.lower() in reserved_names:
        return text, None
    target = next(
        (skill for skill in skills if skill.name.lower() == name.lower()),
        None,
    )
    if target is None:
        return text, None
    if not target.user_invocable:
        raise ValueError(f'skill "{target.name}" is not user-invocable')
    return (
        format_skill_prompt(
            target,
            args,
            max_body_chars=max_body_chars,
        ),
        target,
    )


def skill_to_payload(
    skill: Skill,
    *,
    max_body_chars: int = 50_000,
) -> dict[str, Any]:
    """Serialize one loaded skill consistently for tools and RPC callers."""
    body = skill.body
    truncated = len(body) > max_body_chars
    if truncated:
        body = body[:max_body_chars] + "\n\n[truncated]"
    scripts_path = skill.dir_path / "scripts"
    payload: dict[str, Any] = {
        "ok": True,
        "name": skill.name,
        "description": skill.description,
        "body": body,
        "skill_path": str(skill.dir_path),
        "user_invocable": skill.user_invocable,
    }
    if truncated:
        payload["truncated"] = True
    if scripts_path.is_dir():
        payload["scripts_path"] = str(scripts_path)
    if skill.argument_hint:
        payload["argument_hint"] = skill.argument_hint
    if skill.allowed_tools:
        payload["allowed_tools"] = list(skill.allowed_tools)
    return payload


__all__ = [
    "CLAUDE_SKILLS_ENV",
    "GLOBAL_SKILLS_ALLOW_ENV",
    "GLOBAL_SKILLS_DENY_ENV",
    "MAX_ARGUMENT_HINT_CHARS",
    "MAX_PROMPT_SKILLS",
    "MAX_PROMPT_SKILL_DESCRIPTION_CHARS",
    "MAX_PROMPT_SKILL_INDEX_CHARS",
    "ORCA_REPLACED_SKILLS",
    "ORCA_VISUALS_SKILL_NAME",
    "RESERVED_SKILL_COMMAND_NAMES",
    "SKILL_FILE",
    "SOURCE_LING",
    "Skill",
    "SkillLoadResult",
    "claude_skills_enabled",
    "expand_skill_command",
    "format_skill_prompt",
    "format_skills_index",
    "global_claude_skills_root",
    "global_skills_root",
    "load_skills",
    "read_skill_source",
    "skill_available_on_surface",
    "skill_to_payload",
    "workspace_claude_skills_root",
    "workspace_skills_root",
]
