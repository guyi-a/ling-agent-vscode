"""Read-only prompt inventory and baseline for parity stage 8.5.1.

This script does not modify runtime prompt/tool code. It builds deterministic
fixture workspaces, assembles the current prompts with the same factories used
by the coding agent, and prints a stable JSON snapshot.

Run from the ``ling`` directory:

    .venv/bin/python -m ling_eval.prompt_baseline
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import platform
import re
import shutil
from contextlib import contextmanager
from dataclasses import asdict
from datetime import date
from pathlib import Path
from typing import Any, Iterator, Sequence

from ling_agent.background_tasks import background_notification_message
from ling_agent.command_process import CommandResult
from ling_agent.compaction.config import CompactionConfig
from ling_agent.compaction.prompt import (
    summary_instructions,
    trigger_prompt,
    wrap_prior_summary,
    wrap_summary,
)
from ling_agent.compaction.summarizer import (
    build_summarizer_messages,
    truncate_text,
)
from ling_agent.config import HarnessConfig
from ling_agent.events import BackgroundTaskNotice
from ling_agent.file_state import FileReadTracker
from ling_agent.mcp import McpManager, create_mcp_tools
from ling_agent.memory import MemoryStore, format_memories_for_prompt, load_memories
from ling_agent.plans import PlanStore
from ling_agent.prompt import (
    ASK_POLICY,
    BROWSER_POLICY,
    COMMUNICATION_POLICY,
    COMPLETION_POLICY,
    COMPUTER_POLICY,
    DURABLE_MEMORY_POLICY,
    IDENTITY,
    INLINE_VISUALIZATION_POLICY,
    MCP_POLICY,
    MEMORY_POLICY,
    ORCA_CONTEXT,
    OPERATING_PRINCIPLES,
    ORCA_WEB_POLICY,
    PLAN_MODE_POLICY,
    PRECEDENCE_POLICY,
    SAFETY_POLICY,
    SKILL_POLICY,
    SUBAGENT_POLICY,
    SURFACE_NAMES,
    TOOL_POLICY,
    USER_CONTEXT_POLICY,
    WEB_POLICY,
    build_system_prompt,
)
from ling_agent.skills import (
    Skill,
    format_skill_prompt,
    format_skills_index,
    load_skills,
    skill_available_on_surface,
)
from ling_agent.agent import _selection_context
from ling_agent.selections import UserSelection
from ling_agent.subagents import EXPLORE_TOOL_NAMES, build_explore_prompt
from ling_agent.tools import (
    create_browser_tools,
    create_command_tools,
    create_computer_tools,
    create_document_tools,
    create_file_tools,
    create_memory_tools,
    create_mutation_tools,
    create_plan_tools,
    create_question_tools,
    create_search_tools,
    create_skill_tools,
    create_subagent_tools,
    create_web_tools,
)
from ling_agent.tools.spill import maybe_spill_output
from ling_agent.workspace import Workspace, WorkspaceFileError
from ling_agent.browser_bridge import BrowserBridge
from ling_agent.web import WebClient
from ling_comment.prompt import (
    build_user_prompt as build_comment_user_prompt,
    system_prompt as comment_system_prompt,
)
from ling_comment.targets import CommentTarget, analyze_target
from ling_core import ToolContext
from ling_ai.types import ToolCall

REPO_ROOT = Path(__file__).resolve().parents[2]
BUILTIN_SKILLS_ROOT = REPO_ROOT / ".agents" / "skills"
LING_SELF_SOURCE = (
    REPO_ROOT / ".agents" / "skills" / "ling-self" / "SKILL.md"
)
LING_SELF_BUNDLED = (
    REPO_ROOT
    / "ling-vscode"
    / "resources"
    / "skills"
    / "ling-self"
    / "SKILL.md"
)
WORKSPACE_MARKER = "ling-prompt-baseline-fixture"

FIXTURE_AGENTS = (
    "# Fixture project\n\n"
    "- Run focused tests before the full suite.\n"
    "- Keep replies concise.\n"
)
FIXTURE_MEMORY_BODY = "Keep answers concise and cite verification."
FIXTURE_GLOBAL_MEMORY_BODY = "Prefer short, direct progress updates."
FIXTURE_MEMORY_FILE = "\n".join(
    [
        "---",
        "name: concise",
        "description: Concise response style",
        "alwaysApply: true",
        "---",
        "",
        FIXTURE_MEMORY_BODY,
        "",
    ]
)
FIXTURE_GLOBAL_MEMORY_FILE = "\n".join(
    [
        "---",
        "name: updates",
        "description: Progress update style",
        "alwaysApply: true",
        "---",
        "",
        FIXTURE_GLOBAL_MEMORY_BODY,
        "",
    ]
)

TOOL_SOURCES = {
    "read_file": "ling/ling_agent/tools/files.py",
    "list_files": "ling/ling_agent/tools/files.py",
    "write_file": "ling/ling_agent/tools/files.py",
    "edit_file": "ling/ling_agent/tools/files.py",
    "search_codebase": "ling/ling_agent/tools/search.py",
    "glob": "ling/ling_agent/tools/search.py",
    "grep": "ling/ling_agent/tools/search.py",
    "run_command": "ling/ling_agent/tools/commands.py",
    "extract_document_text": "ling/ling_agent/tools/documents.py",
    "ask_user": "ling/ling_agent/tools/questions.py",
    "load_skill": "ling/ling_agent/tools/skills.py",
    "create_plan": "ling/ling_agent/tools/plan.py",
    "update_plan": "ling/ling_agent/tools/plan.py",
    "todo_write": "ling/ling_agent/tools/plan.py",
    "spawn_subagent": "ling/ling_agent/tools/subagents.py",
    "memory_list": "ling/ling_agent/tools/memory.py",
    "memory_write": "ling/ling_agent/tools/memory.py",
    "memory_delete": "ling/ling_agent/tools/memory.py",
    "web_search": "ling/ling_agent/tools/web.py",
    "web_fetch": "ling/ling_agent/tools/web.py",
    "browser_bridge": "ling/ling_agent/tools/browser.py",
    "computer_list": "ling/ling_agent/tools/computer.py",
    "computer_observe": "ling/ling_agent/tools/computer.py",
    "computer_screenshot": "ling/ling_agent/tools/computer.py",
    "computer_focus": "ling/ling_agent/tools/computer.py",
    "computer_launch": "ling/ling_agent/tools/computer.py",
    "computer_act": "ling/ling_agent/tools/computer.py",
    "computer_stop": "ling/ling_agent/tools/computer.py",
    "mcp_list_servers": "ling/ling_agent/mcp/tools.py",
    "mcp_reload": "ling/ling_agent/mcp/tools.py",
    "mcp_test_server": "ling/ling_agent/mcp/tools.py",
    "mcp_add_server": "ling/ling_agent/mcp/tools.py",
    "mcp_remove_server": "ling/ling_agent/mcp/tools.py",
    "mcp_set_enabled": "ling/ling_agent/mcp/tools.py",
    "mcp_authorize_server": "ling/ling_agent/mcp/tools.py",
    "mcp_revoke_server_auth": "ling/ling_agent/mcp/tools.py",
}

PROMPT_CONSTANT_NAMES = (
    "IDENTITY",
    "OPERATING_PRINCIPLES",
    "PRECEDENCE_POLICY",
    "DURABLE_MEMORY_POLICY",
    "ORCA_CONTEXT",
    "MCP_POLICY",
    "TOOL_POLICY",
    "PLAN_MODE_POLICY",
    "SUBAGENT_POLICY",
    "BROWSER_POLICY",
    "COMPUTER_POLICY",
    "WEB_POLICY",
    "ORCA_WEB_POLICY",
    "SKILL_POLICY",
    "INLINE_VISUALIZATION_POLICY",
    "MEMORY_POLICY",
    "USER_CONTEXT_POLICY",
    "ASK_POLICY",
    "COMMUNICATION_POLICY",
    "COMPLETION_POLICY",
    "SAFETY_POLICY",
)


class _DummyQuestionHandler:
    async def request(self, *args: Any, **kwargs: Any) -> None:
        return None


@contextmanager
def _surface_env(surface: str) -> Iterator[None]:
    previous = os.environ.get("LING_SURFACE")
    os.environ["LING_SURFACE"] = surface
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop("LING_SURFACE", None)
        else:
            os.environ["LING_SURFACE"] = previous


def _reset_dir(path: Path) -> None:
    if path.exists():
        shutil.rmtree(path)
    path.mkdir(parents=True, exist_ok=True)


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _write_fixture_memory(root: Path, global_root: Path) -> None:
    workspace_memory = root / ".agents" / "memory" / "concise.md"
    workspace_memory.parent.mkdir(parents=True, exist_ok=True)
    workspace_memory.write_text(FIXTURE_MEMORY_FILE, encoding="utf-8")
    global_memory = global_root / "updates.md"
    global_memory.parent.mkdir(parents=True, exist_ok=True)
    global_memory.write_text(
        FIXTURE_GLOBAL_MEMORY_FILE,
        encoding="utf-8",
    )


def _empty_mcp_config(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{"mcpServers": {}}\n', encoding="utf-8")
    return path


def _base_tools(
    workspace: Workspace,
    config: HarnessConfig,
    *,
    include_browser: bool = False,
    include_computer: bool = False,
) -> list[Any]:
    root = workspace.root
    tools: list[Any] = [
        *create_file_tools(workspace),
        *create_search_tools(workspace),
        *create_mutation_tools(workspace),
        *create_command_tools(workspace, config),
        *create_document_tools(workspace, config),
        *create_question_tools(_DummyQuestionHandler()),
        *create_skill_tools(()),
        *create_plan_tools(PlanStore(root)),
        *create_subagent_tools(object()),
        *create_memory_tools(
            MemoryStore(root, global_root=root.parent / "global-memory")
        ),
        *create_web_tools(WebClient(api_key="fixture"), config),
    ]
    if include_browser:
        tools.extend(create_browser_tools(BrowserBridge(), config))
    if include_computer:
        tools.extend(create_computer_tools(object(), config))
    return tools


async def _add_mcp_tools(
    tools: list[Any],
    workspace: Workspace,
    mcp_config: Path,
    mcp_state_root: Path,
) -> list[Any]:
    manager = McpManager(
        workspace.root,
        config_path=mcp_config,
        state_root=mcp_state_root,
    )
    reserved = {tool.definition.name for tool in tools}
    tools.extend(await create_mcp_tools(manager, reserved))
    return tools


def _filter_tools(tools: list[Any], *, plan_mode: bool) -> list[Any]:
    excluded = (
        {"write_file", "edit_file"}
        if plan_mode
        else {"create_plan", "update_plan"}
    )
    return [
        tool for tool in tools if tool.definition.name not in excluded
    ]


def _tool_metrics(tools: Sequence[Any]) -> dict[str, Any]:
    definitions = [tool.definition for tool in tools]
    descriptions = sum(len(item.description) for item in definitions)
    parameters_json = sum(
        len(json.dumps(item.parameters, ensure_ascii=False))
        for item in definitions
    )
    definitions_json = sum(
        len(
            json.dumps(
                {
                    "name": item.name,
                    "description": item.description,
                    "parameters": item.parameters,
                },
                ensure_ascii=False,
            )
        )
        for item in definitions
    )
    return {
        "count": len(definitions),
        "description_chars": descriptions,
        "parameters_json_chars": parameters_json,
        "definitions_json_chars": definitions_json,
        "names": [item.name for item in definitions],
    }


def _scenario_prompt(
    scenario: str,
    surface: str,
    workspace_root: Path,
    global_memory_root: Path,
    global_skills: Sequence[Any],
    *,
    plan_mode: bool,
) -> dict[str, Any]:
    workspace = Workspace(workspace_root)
    config = HarnessConfig()
    raw_tools = _base_tools(
        workspace,
        config,
        include_browser=surface != "orca",
    )
    tools = asyncio.run(
        _add_mcp_tools(
            raw_tools,
            workspace,
            _empty_mcp_config(workspace_root.parent / "mcp.json"),
            workspace_root.parent / "mcp-state",
        )
    )
    tools = _filter_tools(tools, plan_mode=plan_mode)
    tool_names = [tool.definition.name for tool in tools]
    skills = (
        tuple(global_skills)
        if scenario == "skills"
        else ()
    )
    with _surface_env(surface):
        prompt = build_system_prompt(
            workspace,
            config=config,
            tool_names=tool_names,
            skills=skills,
            global_memory_root=global_memory_root,
            plan_mode=plan_mode,
        )
        sections = _section_breakdown(
            workspace,
            config,
            tool_names,
            skills,
            global_memory_root,
            plan_mode=plan_mode,
            surface=surface,
            expected=prompt.system_prompt,
        )
    metrics = _tool_metrics(tools)
    visible_skills = [
        skill.name
        for skill in skills
        if (surface == "vscode" or skill.name != "inline-visualization")
        and skill_available_on_surface(skill.name, surface)
    ]
    return {
        "scenario": scenario,
        "surface": surface,
        "plan_mode": plan_mode,
        "visible_skills": visible_skills,
        "system_prompt_chars": len(prompt.system_prompt),
        "system_prompt_sha256": _sha256(prompt.system_prompt),
        "stable_prefix_chars": len(
            prompt.system_prompt.split("\n\n## Environment\n", 1)[0]
        ),
        "stable_prefix_sha256": _sha256(
            prompt.system_prompt.split("\n\n## Environment\n", 1)[0]
        ),
        "component_chars": dict(prompt.component_chars),
        "sources": list(prompt.sources),
        "truncated": prompt.truncated,
        "sections": sections,
        "tools": metrics,
    }


def _section_breakdown(
    workspace: Workspace,
    config: HarnessConfig,
    tool_names: Sequence[str],
    skills: Sequence[Any],
    global_memory_root: Path,
    *,
    plan_mode: bool,
    surface: str,
    expected: str,
) -> list[dict[str, Any]]:
    names = tuple(sorted(set(tool_names)))
    if surface == "orca":
        names = tuple(
            name
            for name in names
            if name != "browser_bridge" and not name.startswith("computer_")
        )
    shell = "PowerShell" if os.name == "nt" else "POSIX shell"
    sections: list[tuple[str, str, str, str]] = []

    def add(
        layer: str,
        name: str,
        text: str,
        component: str = "system_prompt",
    ) -> None:
        sections.append((layer, name, text, component))

    # Stable core layer.
    add("stable", "identity", IDENTITY)
    add("stable", "operating_principles", OPERATING_PRINCIPLES)
    add("stable", "precedence_policy", PRECEDENCE_POLICY)
    add("stable", "durable_memory_policy", DURABLE_MEMORY_POLICY)
    add("stable", "communication_policy", COMMUNICATION_POLICY)
    add("stable", "completion_policy", COMPLETION_POLICY)
    add("stable", "safety_policy", SAFETY_POLICY)

    # Dynamic context layer.
    add(
        "dynamic",
        "environment",
        (
            "## Environment\n\n"
            f"- Surface: {SURFACE_NAMES[surface]}\n"
            f"- Workspace root: {workspace.root}\n"
            f"- Platform: {platform.system()}; shell: {shell}\n"
            "- File tools accept workspace-relative paths. Use absolute paths "
            "only when a tool or skill explicitly requires it.\n"
            "- Project instructions are loaded from AGENTS.md, or from "
            "CLAUDE.md when AGENTS.md is absent, if present."
        ),
    )
    instruction_file = next(
        (
            name
            for name in ("AGENTS.md", "CLAUDE.md")
            if workspace.resolve(name).is_file()
        ),
        None,
    )
    if instruction_file is not None:
        add(
            "dynamic",
            "project_instructions",
            f"Project instructions from {instruction_file}:\n\n"
            + workspace.read_text(instruction_file),
            "memory_files",
        )
    memory_result = load_memories(
        workspace.root,
        global_root=global_memory_root,
        active_paths=(),
    )
    memories_prompt = format_memories_for_prompt(memory_result.memories)
    if memories_prompt:
        add("dynamic", "memory_policy", MEMORY_POLICY)
        add(
            "dynamic",
            "memories",
            memories_prompt,
            "memory_files",
        )
    visible_skills = tuple(
        skill
        for skill in skills
        if (surface == "vscode" or skill.name != "inline-visualization")
        and skill_available_on_surface(skill.name, surface)
    )
    skills_index = format_skills_index(visible_skills)
    if skills_index:
        add("dynamic", "skill_policy", SKILL_POLICY)
        add("dynamic", "skills_index", skills_index, "skills")
    add(
        "dynamic",
        "tool_policy",
        TOOL_POLICY.format(tool_names=", ".join(names)),
    )

    # Mode, host, and feature-specific layer.
    if surface == "orca":
        add("mode_host", "orca_context", ORCA_CONTEXT)
    if plan_mode:
        add(
            "mode_host",
            "plan_mode_policy",
            PLAN_MODE_POLICY.format(date=date.today().isoformat()),
        )
    if "spawn_subagent" in names:
        add("mode_host", "subagent_policy", SUBAGENT_POLICY)
    if "browser_bridge" in names:
        add("mode_host", "browser_policy", BROWSER_POLICY)
    if {"computer_list", "computer_observe"} & set(names):
        add("mode_host", "computer_policy", COMPUTER_POLICY)
    if {"web_search", "web_fetch"} & set(names):
        add(
            "mode_host",
            "web_policy",
            ORCA_WEB_POLICY if surface == "orca" else WEB_POLICY,
        )
    if any(name.startswith("mcp_") for name in names):
        add("mode_host", "mcp_policy", MCP_POLICY)
    if any(skill.name == "inline-visualization" for skill in visible_skills):
        add(
            "mode_host",
            "inline_visualization_policy",
            INLINE_VISUALIZATION_POLICY,
        )
    add("mode_host", "user_context_policy", USER_CONTEXT_POLICY)
    if "ask_user" in names:
        add("mode_host", "ask_policy", ASK_POLICY)

    joined = "\n\n".join(text for _, _, text, _ in sections)
    if joined != expected:
        raise AssertionError(
            "prompt section breakdown no longer matches build_system_prompt"
        )
    return [
        {
            "layer": layer,
            "name": name,
            "component": component,
            "chars": len(text),
        }
        for layer, name, text, component in sections
    ]

def _fixture_matrix(workspace_root: Path) -> list[dict[str, Any]]:
    global_memory_root = workspace_root.parent / "global-memory"
    skill_result = load_skills(
        BUILTIN_SKILLS_ROOT,
        workspace_root,
    )
    builtin_skills = skill_result.skills
    results: list[dict[str, Any]] = []
    scenarios = (
        ("clean", False),
        ("agents", False),
        ("memory", False),
        ("skills", False),
        ("plan", True),
    )
    for scenario, plan_mode in scenarios:
        for surface in ("orca", "vscode"):
            _reset_dir(workspace_root)
            _reset_dir(global_memory_root)
            if scenario == "agents":
                (workspace_root / "AGENTS.md").write_text(
                    FIXTURE_AGENTS,
                    encoding="utf-8",
                )
            elif scenario == "memory":
                _write_fixture_memory(workspace_root, global_memory_root)
            results.append(
                _scenario_prompt(
                    scenario,
                    surface,
                    workspace_root,
                    global_memory_root,
                    builtin_skills,
                    plan_mode=plan_mode,
                )
            )
    return results


def _all_tools_inventory(workspace_root: Path) -> dict[str, Any]:
    _reset_dir(workspace_root)
    workspace = Workspace(workspace_root)
    config = HarnessConfig()
    tools = _base_tools(
        workspace,
        config,
        include_browser=True,
        include_computer=True,
    )
    tools = asyncio.run(
        _add_mcp_tools(
            tools,
            workspace,
            _empty_mcp_config(workspace_root.parent / "mcp.json"),
            workspace_root.parent / "mcp-state",
        )
    )
    entries = []
    for tool in tools:
        definition = tool.definition
        entries.append(
            {
                "name": definition.name,
                "source": TOOL_SOURCES.get(definition.name, "unknown"),
                "description_chars": len(definition.description),
                "parameters_json_chars": len(
                    json.dumps(definition.parameters, ensure_ascii=False)
                ),
                "description": definition.description,
            }
        )
    summary = _tool_metrics(tools)
    return {
        "summary": summary,
        "tools": entries,
        "dynamic_templates": [
            {
                "name": "mcp_<server>__<tool>",
                "source": "ling/ling_agent/mcp/tools.py",
                "template": (
                    "{descriptor.description}\\n\\n"
                    "Provided by MCP server {server.name!r} "
                    "as tool {descriptor.remote_name!r}."
                ),
                "note": "Only present when an MCP server exposes tools.",
            }
        ],
    }


def _prompt_constants() -> list[dict[str, Any]]:
    import ling_agent.prompt as prompt_module

    source = (REPO_ROOT / "ling/ling_agent/prompt.py").read_text(
        encoding="utf-8"
    )
    lines = source.splitlines()
    locations: dict[str, int] = {}
    for index, line in enumerate(lines, start=1):
        match = re.match(r"^([A-Z][A-Z0-9_]*) = ", line)
        if match:
            locations[match.group(1)] = index
    result = []
    for name in PROMPT_CONSTANT_NAMES:
        value = getattr(prompt_module, name)
        result.append(
            {
                "name": name,
                "line": locations.get(name),
                "raw_chars": len(value),
            }
        )
    return result


def _subprompt_inventory(workspace_root: Path) -> dict[str, Any]:
    _reset_dir(workspace_root)
    workspace = Workspace(workspace_root)
    config = HarnessConfig()
    explore_prompt = build_explore_prompt(
        str(workspace.root),
        "Locate the fixture echo function.",
    )
    explore_tools = [
        tool
        for tool in [
            *create_file_tools(workspace),
            *create_search_tools(workspace),
        ]
        if tool.definition.name in EXPLORE_TOOL_NAMES
    ]
    summary_sample = (
        "## 1. User Intent\n> Fix the fixture.\n\n"
        "## 2. Task Progress\n- none\n\n"
        "## 3. Current Plan & Open Items\n- done\n\n"
        "## 4. Key Technical Context & Recall Anchors\n- none\n\n"
        "## 5. Handoff\nContinue."
    )
    compaction_tools_sample = truncate_text(
        "x" * 100_000,
        CompactionConfig(),
    )
    summarizer_messages = build_summarizer_messages(
        [],
        "",
        CompactionConfig(),
    )
    sample_target = CommentTarget(
        path="sample.py",
        language_id="python",
        symbol_name="add",
        symbol_kind="function",
        start_line=1,
        source_text=(
            'def add(a: int, b: int = 1) -> int:\n'
            '    """Return the sum."""\n'
            "    return a + b\n"
        ),
    )
    sample_analysis = analyze_target(sample_target)
    sample_selection = UserSelection(
        kind="editor",
        label="src/sample.py",
        text="value = 1\nvalue += 2",
        line_count=2,
        path="src/sample.py",
        start_line=1,
        end_line=2,
    )
    selection_wrapper = _selection_context((sample_selection,))
    sample_skill = Skill(
        name="sample",
        description="Fixture skill",
        body="Follow the fixture steps.",
        dir_path=workspace_root / "sample-skill",
    )
    slash_skill_prompt = format_skill_prompt(sample_skill, "arg1")
    orca_context_file = REPO_ROOT / "ling-cli/src/acp/orca-context.ts"
    orca_context_markers = [
        {"name": match.group(1), "chars": len(match.group(2)), "text": match.group(2)}
        for match in re.finditer(
            r'const\s+([A-Z_]+)\s*=\s*\n?\s*"([^"]*)"',
            orca_context_file.read_text(encoding="utf-8"),
        )
    ]
    return {
        "explore": {
            "source": "ling/ling_agent/subagents.py",
            "prompt_chars": len(explore_prompt),
            "prompt": explore_prompt,
            "tools": _tool_metrics(explore_tools),
            "notes": "No AGENTS/memory/skills injected into explore prompt.",
        },
        "compaction": {
            "source": "ling/ling_agent/compaction/prompt.py",
            "summary_instructions_chars": len(summary_instructions),
            "trigger_prompt_chars": len(trigger_prompt),
            "wrap_summary_sample_chars": len(
                wrap_summary("compaction-baseline", summary_sample)
            ),
            "wrap_prior_summary_sample_chars": len(
                wrap_prior_summary(summary_sample)
            ),
            "manual_focus_prefix": "Manual compaction focus from the user:\n",
            "tool_result_prefix_sample": "[tool result: read_file]\n",
            "truncation_sample_chars": len(compaction_tools_sample),
            "summarizer_message_count": len(summarizer_messages),
            "summarizer_first_message_chars": (
                len(summarizer_messages[0].content)
                if summarizer_messages
                else 0
            ),
            "notes": (
                "Summarizer prompt is standalone; wrapped summaries are "
                "replayed as user messages."
            ),
        },
        "comment": {
            "source": "ling/ling_comment/prompt.py",
            "python_system_prompt_chars": len(comment_system_prompt("python")),
            "typescript_system_prompt_chars": len(
                comment_system_prompt("typescript")
            ),
            "sample_user_prompt_chars": len(
                build_comment_user_prompt(sample_target, sample_analysis)
            ),
            "sample_user_prompt": build_comment_user_prompt(
                sample_target,
                sample_analysis,
            ),
        },
        "user_context": {
            "selection_wrapper_source": "ling/ling_agent/agent.py:138-158",
            "selection_wrapper_chars": len(selection_wrapper),
            "selection_wrapper": selection_wrapper,
            "attachment_files_prefix": (
                "Attached files (use extract_document_text for "
                "PDF/DOCX/PPTX, or other tools/commands as needed):\n"
            ),
            "image_unavailable_sample": (
                "[image attachment unavailable: .agents/attachments/example.png]"
            ),
            "note": "User-attached files and quoted selections are wrapped "
                    "before the user message reaches the model.",
        },
        "slash_skill_expansion": {
            "python_source": "ling/ling_agent/skills.py:625-662",
            "ts_source": "ling-cli/src/acp/commands.ts:498-545",
            "python_sample_chars": len(slash_skill_prompt),
            "python_sample": slash_skill_prompt,
            "note": "TS ACP slash expansion mirrors this template; both "
                    "include body truncation markers.",
        },
        "orca_portable_context": {
            "source": "ling-cli/src/acp/orca-context.ts",
            "markers": orca_context_markers,
            "note": "Orca-injected continuation/handoff blocks are external "
                    "model-visible context; Ling only detects them for title "
                    "suppression.",
        },
    }


def _feedback_inventory(workspace_root: Path) -> dict[str, Any]:
    _reset_dir(workspace_root)
    workspace = Workspace(workspace_root)

    guard_root = workspace_root / ".agents" / "feedback-fixture"
    guard_root.mkdir(parents=True, exist_ok=True)
    guard_file = guard_root / "notes.txt"
    guard_file.write_text("first\n", encoding="utf-8")
    tracker = FileReadTracker()
    not_read = tracker.check_editable(guard_file, label="notes.txt")
    tracker.mark_read(guard_file)
    guard_file.write_text("changed\n", encoding="utf-8")
    changed = tracker.check_editable(guard_file, label="notes.txt")

    skill_tool = create_skill_tools(())[0]
    skill_error = skill_tool.handler(
        ToolCall(
            id="call-skill",
            name="load_skill",
            arguments={"name": "missing"},
        ),
        ToolContext(step=1),
    )
    if hasattr(skill_error, "output"):
        skill_error_text = str(skill_error.output)
    else:
        skill_error_text = str(skill_error)

    question_handler = _DummyQuestionHandler()
    question_tool = create_question_tools(question_handler)[0]
    ask_cancel = asyncio.run(
        question_tool.handler(
            ToolCall(
                id="call-question",
                name="ask_user",
                arguments={
                    "questions": [
                        {
                            "question": "Which option?",
                            "options": ["A", "B"],
                        }
                    ]
                },
            ),
            ToolContext(step=1),
        )
    )
    ask_cancel_text = str(
        ask_cancel.output if hasattr(ask_cancel, "output") else ask_cancel
    )

    background_start = CommandResult(
        stdout="building\n",
        stderr="",
        exit_code=None,
        backgrounded=True,
        task_id="task-baseline",
        log_path=".agents/background/task-baseline.log",
    ).to_tool_execution().output
    timeout_result = CommandResult(
        stdout="",
        stderr="",
        exit_code=None,
        timed_out=True,
        timeout_seconds=3600,
    ).to_tool_execution().output
    background_notice = background_notification_message(
        (
            BackgroundTaskNotice(
                id="task-baseline",
                description="Build fixture",
                status="completed",
                summary="done",
                kind="command",
                exit_code=0,
                log_path=".agents/background/task-baseline.log",
            ),
        )
    ).content

    spill = maybe_spill_output(
        workspace,
        session_id="session-baseline",
        call_id="call-baseline",
        text="x" * (HarnessConfig().spill_threshold_chars + 1),
        config=HarnessConfig(),
    )
    spill_notice = ""
    if spill.spilled:
        marker = spill.text.find("[Output spilled to")
        spill_notice = spill.text[marker:] if marker >= 0 else ""

    replace_error = ""
    target = workspace_root / "edit-fixture.txt"
    target.write_text("hello\n", encoding="utf-8")
    try:
        workspace.replace_text("edit-fixture.txt", "missing", "new")
    except WorkspaceFileError as exc:
        replace_error = str(exc)

    return {
        "read_guard": {
            "source": "ling/ling_agent/file_state.py",
            "not_read": not_read,
            "not_read_chars": len(not_read or ""),
            "changed": changed,
            "changed_chars": len(changed or ""),
        },
        "skill_not_found": {
            "source": "ling/ling_agent/tools/skills.py",
            "text": skill_error_text,
            "chars": len(skill_error_text),
        },
        "ask_user_cancel": {
            "source": "ling/ling_agent/tools/questions.py",
            "text": ask_cancel_text,
            "chars": len(ask_cancel_text),
        },
        "command_background_start": {
            "source": "ling/ling_agent/command_process.py",
            "text": str(background_start),
            "chars": len(str(background_start)),
        },
        "command_timeout": {
            "source": "ling/ling_agent/command_process.py",
            "text": str(timeout_result),
            "chars": len(str(timeout_result)),
        },
        "background_completion_notice": {
            "source": "ling/ling_agent/background_tasks.py",
            "text": background_notice,
            "chars": len(background_notice),
        },
        "spill_notice": {
            "source": "ling/ling_agent/tools/spill.py",
            "text": spill_notice,
            "chars": len(spill_notice),
        },
        "edit_text_not_found": {
            "source": "ling/ling_agent/workspace.py",
            "text": replace_error,
            "chars": len(replace_error),
        },
        "approval_feedback": {
            "source": "ling/ling_agent/approvals.py",
            "samples": [
                "Permission denied",
                "Approval timed out",
                "Approval cancelled",
                "User denied the tool call: <feedback>",
            ],
        },
        "orca_background_notice": {
            "source": "ling-cli/src/acp/background-tasks.ts",
            "max_output_chars": 4000,
            "fields": [
                "Background command <status>: <description>",
                "Task: <id>[ · exit code N]",
                "Error: <error>",
                "Output tail:\\n<summary>",
                "Log: <path>",
            ],
            "note": "User-visible assistant notice; not a model prompt.",
        },
    }


def _file_metrics(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {
            "path": str(path),
            "exists": False,
        }
    text = path.read_text(encoding="utf-8")
    headings = [
        line
        for line in text.splitlines()
        if line.startswith("#")
    ]
    markers = {
        "四种审批": "审批模式有四种" in text,
        "Plan 限制": "Plan 限制" in text,
        "Edit automatically": "Edit automatically" in text,
        "Tasks 面板": "Tasks 面板" in text,
        "Tasks panel": "Tasks panel" in text,
        "Marketplace 仅 Windows": (
            "Marketplace 目前只发布 Windows x64" in text
        ),
    }
    return {
        "path": str(path),
        "exists": True,
        "chars": len(text),
        "bytes": len(text.encode("utf-8")),
        "lines": len(text.splitlines()),
        "sha256": _sha256(text),
        "headings": headings,
        "markers": markers,
    }


def _ling_self_inventory() -> dict[str, Any]:
    source = _file_metrics(LING_SELF_SOURCE)
    bundled = _file_metrics(LING_SELF_BUNDLED)
    description = ""
    if LING_SELF_SOURCE.is_file():
        for line in LING_SELF_SOURCE.read_text(
            encoding="utf-8"
        ).splitlines():
            if line.startswith("description:"):
                description = line.split(":", 1)[1].strip()
                break
    removed = not source.get("exists") and not bundled.get("exists")
    return {
        "removed": removed,
        "source": source,
        "bundled": bundled,
        "same_content": (
            source.get("sha256") == bundled.get("sha256")
            if source.get("exists") and bundled.get("exists")
            else False
        ),
        "trigger_description": description,
    }


def build_snapshot(workspace_root: Path) -> dict[str, Any]:
    workspace_root = workspace_root.resolve()
    workspace_root.parent.mkdir(parents=True, exist_ok=True)
    global_memory_root = workspace_root.parent / "global-memory"
    fixtures = _fixture_matrix(workspace_root)
    all_tools = _all_tools_inventory(workspace_root)
    subprompts = _subprompt_inventory(workspace_root)
    feedback = _feedback_inventory(workspace_root)
    ling_self = _ling_self_inventory()
    builtin_skills = load_skills(BUILTIN_SKILLS_ROOT, workspace_root)
    return {
        "meta": {
            "purpose": "Task 8.5.1 prompt inventory and baseline",
            "runtime_code_changed": False,
            "workspace_fixture": str(workspace_root),
            "platform": platform.system(),
            "date": date.today().isoformat(),
            "builtin_skills_root": str(BUILTIN_SKILLS_ROOT),
            "builtin_skill_names": [
                skill.name for skill in builtin_skills.skills
            ],
            "fixture_agents": FIXTURE_AGENTS,
            "fixture_memory": FIXTURE_MEMORY_BODY,
            "fixture_global_memory": FIXTURE_GLOBAL_MEMORY_BODY,
            "fixture_note": (
                "All fixtures include the runtime tool factories: "
                "ask_user, web tools, browser on VS Code, and 8 MCP "
                "management tools; MCP config is empty; skills fixture "
                "loads repository builtin skills without ~/.agents/skills."
            ),
        },
        "prompt_constants": _prompt_constants(),
        "fixtures": fixtures,
        "all_tools": all_tools,
        "subprompts": subprompts,
        "feedback": feedback,
        "ling_self": ling_self,
    }


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Print the Ling prompt inventory/baseline JSON."
    )
    default_workspace = (
        Path("/tmp") / WORKSPACE_MARKER
        if os.name != "nt"
        else Path(os.environ.get("TEMP", ".")) / WORKSPACE_MARKER
    )
    parser.add_argument(
        "--workspace",
        default=str(default_workspace),
        help="Fixed fixture workspace path (kept for reproducible lengths).",
    )
    parser.add_argument(
        "--output",
        help="Write JSON to this file instead of stdout.",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    workspace_root = Path(args.workspace)
    snapshot = build_snapshot(workspace_root)
    payload = json.dumps(snapshot, ensure_ascii=False, indent=2)
    if args.output:
        output = Path(args.output)
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(payload + "\n", encoding="utf-8")
    else:
        print(payload)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
