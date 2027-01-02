"""Tests for skill discovery, prompt injection, and load_skill."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from unittest.mock import patch

import pytest

from ling_agent import (
    HarnessConfig,
    Skill,
    Workspace,
    build_system_prompt,
    create_file_tools,
    create_skill_tools,
    expand_skill_command,
    format_skill_prompt,
    format_skills_index,
    load_skills,
    workspace_skills_root,
)
from ling_agent.skills import (
    MAX_PROMPT_SKILLS,
    MAX_PROMPT_SKILL_INDEX_CHARS,
    skill_to_payload,
)
from ling_agent.tools.spill import create_spill_hook
from ling_agent.workspace import WorkspacePathError
from ling_ai.types import ToolCall
from ling_core import PostToolUse, ToolContext

CONTEXT = ToolContext(step=1)


def _write_skill(
    root: Path,
    name: str,
    *,
    description: str = "A test skill",
    body: str = "Skill body.",
    extra: str = "",
    raw: str | None = None,
) -> Path:
    skill_dir = root / name
    skill_dir.mkdir(parents=True, exist_ok=True)
    text = (
        raw
        if raw is not None
        else (
            "---\n"
            f"name: {name}\n"
            f'description: "{description}"\n'
            f"{extra}"
            "---\n\n"
            f"{body}\n"
        )
    )
    (skill_dir / "SKILL.md").write_text(text, encoding="utf-8")
    return skill_dir


def _call(name: str, arguments: dict[str, object]) -> ToolCall:
    return ToolCall(id="call-1", name=name, arguments=arguments)


def test_load_skills_parses_frontmatter_and_body() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        _write_skill(
            root,
            "pdf",
            description="PDF toolbox",
            body="# PDF\n\nUse pypdf.",
            extra="disable-model-invocation: false\n",
        )

        result = load_skills(root, Path(temp) / "workspace")
        assert len(result.skills) == 1
        skill = result.skills[0]
        assert skill.name == "pdf"
        assert skill.description == "PDF toolbox"
        assert skill.body == "# PDF\n\nUse pypdf."
        assert skill.dir_path == (root / "pdf").resolve()
        assert not skill.disable_model_invocation


def test_builtin_skills_exclude_removed_ling_self() -> None:
    with tempfile.TemporaryDirectory() as temp:
        builtin_root = Path(__file__).resolve().parents[2] / ".agents" / "skills"
        result = load_skills(builtin_root, Path(temp) / "workspace")
    names = {skill.name for skill in result.skills}
    assert "ling-self" not in names
    assert {
        "pdf",
        "pptx",
        "docx",
        "inline-visualization",
        "browser-bridge",
        "frontend-design",
        "computer-use",
    } <= names


def test_builtin_skill_wins_over_global_and_workspace() -> None:
    with tempfile.TemporaryDirectory() as temp:
        builtin = Path(temp) / "builtin"
        global_root = Path(temp) / "global"
        workspace_root = Path(temp) / "workspace"
        _write_skill(builtin, "pdf", description="bundled")
        _write_skill(global_root, "pdf", description="global")
        _write_skill(
            workspace_skills_root(workspace_root),
            "pdf",
            description="project",
        )

        result = load_skills(
            builtin,
            workspace_root,
            global_root=global_root,
        )
        assert [skill.description for skill in result.skills] == ["bundled"]
        assert not result.diagnostics


def test_global_untagged_skill_loads_and_managed_copy_is_skipped() -> None:
    with tempfile.TemporaryDirectory() as temp:
        builtin = Path(temp) / "builtin"
        global_root = Path(temp) / "global"
        workspace_root = Path(temp) / "workspace"
        _write_skill(builtin, "pdf", description="bundled")
        _write_skill(global_root, "review", description="user global")
        _write_skill(
            global_root,
            "mirror",
            description="managed mirror",
            extra="source: ling\n",
        )

        result = load_skills(
            builtin,
            workspace_root,
            global_root=global_root,
        )
        descriptions = {
            skill.name: skill.description for skill in result.skills
        }
        assert descriptions == {
            "pdf": "bundled",
            "review": "user global",
        }


def test_global_skill_wins_over_workspace() -> None:
    with tempfile.TemporaryDirectory() as temp:
        workspace_root = Path(temp) / "workspace"
        global_root = Path(temp) / "global"
        _write_skill(global_root, "review", description="global")
        _write_skill(
            workspace_skills_root(workspace_root),
            "review",
            description="project",
        )

        result = load_skills(
            None,
            workspace_root,
            global_root=global_root,
        )
        assert [skill.description for skill in result.skills] == ["global"]


def test_frontmatter_parses_block_scalars_and_source() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        _write_skill(
            root,
            "review",
            raw=(
                "---\n"
                "name: review\n"
                "description: >-\n"
                "  Review code changes with the\n"
                "  security subagent.\n"
                "source: ling\n"
                "metadata:\n"
                "  surface: ide\n"
                "---\n\n"
                "Body\n"
            ),
        )
        _write_skill(
            root,
            "canvas",
            raw=(
                "---\n"
                "name: canvas\n"
                "description: |\n"
                "  Line one.\n"
                "  Line two.\n"
                "---\n\n"
                "Body\n"
            ),
        )

        result = load_skills(root, Path(temp) / "workspace")
        by_name = {skill.name: skill for skill in result.skills}
        assert (
            by_name["review"].description
            == "Review code changes with the security subagent."
        )
        assert by_name["review"].source == "ling"
        assert by_name["canvas"].description == "Line one.\nLine two."
        assert by_name["canvas"].source is None


def test_invalid_workspace_skill_does_not_shadow_builtin() -> None:
    with tempfile.TemporaryDirectory() as temp:
        builtin = Path(temp) / "builtin"
        workspace_root = Path(temp) / "workspace"
        _write_skill(builtin, "pdf", description="bundled")
        _write_skill(
            workspace_skills_root(workspace_root),
            "pdf",
            description="",
        )

        result = load_skills(builtin, workspace_root)
        assert [skill.description for skill in result.skills] == ["bundled"]
        assert any("description is required" in item for item in result.diagnostics)


def test_invalid_names_and_mismatches_are_dropped() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        _write_skill(root, "pdf", raw="---\nname: other\ndescription: x\n---\n")
        _write_skill(root, "Bad_Name", description="x")
        _write_skill(root, "ok", description="x" * 1025)

        result = load_skills(root, Path(temp) / "workspace")
        assert result.skills == ()
        joined = "\n".join(result.diagnostics)
        assert "must match directory" in joined
        assert "invalid skill name" in joined
        assert "exceeds 1024" in joined


def test_frontmatter_handles_crlf_and_single_quotes() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        _write_skill(
            root,
            "docx",
            raw=(
                "---\r\n"
                "name: docx\r\n"
                "description: 'Word tools'\r\n"
                "---\r\n\r\n"
                "Body\r\n"
            ),
        )

        result = load_skills(root, Path(temp) / "workspace")
        assert result.skills[0].description == "Word tools"
        assert result.skills[0].body == "Body"


def test_index_formats_and_filters_disabled_skills() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        _write_skill(root, "pdf", description="PDF tools")
        _write_skill(
            root,
            "pptx",
            description="Slides",
            extra="disable-model-invocation: true\n",
        )

        result = load_skills(root, Path(temp) / "workspace")
        index = format_skills_index(result.skills)
        assert "## Skills" in index
        assert "- **pdf** — PDF tools" in index
        assert "pptx" not in index


def test_prompt_includes_skills_section() -> None:
    with tempfile.TemporaryDirectory() as temp:
        workspace_root = Path(temp) / "workspace"
        workspace_root.mkdir()
        skills_root = Path(temp) / "skills"
        _write_skill(skills_root, "pdf", description="PDF tools")
        skills = load_skills(skills_root, workspace_root).skills

        prompt = build_system_prompt(
            Workspace(workspace_root),
            skills=skills,
        )
        assert "## Skills" in prompt.system_prompt
        assert "- **pdf** — PDF tools" in prompt.system_prompt
        assert "skills" in prompt.sources


def test_load_skill_tool_returns_body_and_paths() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        skill_dir = _write_skill(root, "pdf", body="Playbook")
        (skill_dir / "scripts").mkdir()
        tools = create_skill_tools(load_skills(root, Path(temp)).skills)

        output = tools[0].handler(
            _call("load_skill", {"name": "pdf"}),
            CONTEXT,
        )
        assert isinstance(output, str)
        payload = json.loads(output)
        assert payload["ok"] is True
        assert payload["name"] == "pdf"
        assert payload["body"] == "Playbook"
        assert payload["skill_path"] == str(skill_dir.resolve())
        assert payload["scripts_path"] == str((skill_dir / "scripts").resolve())


def test_load_skill_tool_rejects_unknown_name() -> None:
    with tempfile.TemporaryDirectory() as temp:
        tools = create_skill_tools(())
        result = tools[0].handler(
            _call("load_skill", {"name": "missing"}),
            CONTEXT,
        )
        payload = json.loads(result.output)
        assert result.is_error is True
        assert payload["ok"] is False
        assert payload["available"] == []


def test_spill_hook_exempts_load_skill() -> None:
    with tempfile.TemporaryDirectory() as temp:
        workspace = Workspace(Path(temp))
        hook = create_spill_hook(
            workspace,
            session_id="session-1",
            config=HarnessConfig(spill_threshold_chars=10),
            exempt_tools=frozenset({"load_skill"}),
        )

        def event(name: str) -> PostToolUse:
            return PostToolUse(
                call=_call(name, {}),
                output="x" * 100,
                context=CONTEXT,
            )

        assert hook(event("load_skill")) is None
        decision = hook(event("read_file"))
        assert decision is not None
        assert "[Output spilled" in decision.output


def test_read_file_allows_skill_root_absolute_paths() -> None:
    with tempfile.TemporaryDirectory() as temp:
        workspace_root = Path(temp) / "workspace"
        workspace_root.mkdir()
        skills_root = Path(temp) / "skills"
        skill_dir = _write_skill(skills_root, "pdf", body="Reference")
        workspace = Workspace(workspace_root)
        tools = create_file_tools(
            workspace,
            extra_read_roots=(skills_root,),
        )

        output = tools[0].handler(
            _call(
                "read_file",
                {"path": str(skill_dir / "SKILL.md")},
            ),
            CONTEXT,
        )
        assert "Reference" in output

        outside = Path(temp) / "outside.txt"
        outside.write_text("secret", encoding="utf-8")
        with pytest.raises(WorkspacePathError):
            tools[0].handler(
                _call("read_file", {"path": str(outside)}),
                CONTEXT,
            )


def test_global_shared_skill_allow_and_deny_filters() -> None:
    with tempfile.TemporaryDirectory() as temp:
        global_root = Path(temp) / "global"
        workspace_root = Path(temp) / "workspace"
        _write_skill(global_root, "review", description="review shared")
        _write_skill(global_root, "orca-cli", description="orca cli")
        _write_skill(global_root, "orca-computer-use", description="orca cu")
        _write_skill(global_root, "project-only", description="global")
        _write_skill(
            workspace_root / ".agents" / "skills",
            "workspace-skill",
            description="workspace",
        )

        with patch.dict(
            os.environ,
            {
                "LING_GLOBAL_SKILLS_ALLOW": "review,orca-*",
                "LING_GLOBAL_SKILLS_DENY": "orca-computer-use",
            },
        ):
            result = load_skills(
                None,
                workspace_root,
                global_root=global_root,
            )
        assert {skill.name for skill in result.skills} == {
            "review",
            "orca-cli",
            "workspace-skill",
        }

        with patch.dict(
            os.environ,
            {
                "LING_GLOBAL_SKILLS_ALLOW": "",
                "LING_GLOBAL_SKILLS_DENY": "orca-*,run-ci-*",
            },
        ):
            result = load_skills(
                None,
                workspace_root,
                global_root=global_root,
            )
        assert {skill.name for skill in result.skills} == {
            "review",
            "project-only",
            "workspace-skill",
        }


def test_claude_skills_are_opt_in_and_lower_priority() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        builtin = root / "builtin"
        global_root = root / "global-agents"
        global_claude = root / "global-claude"
        workspace_root = root / "workspace"
        workspace_agents = workspace_root / ".agents" / "skills"
        workspace_claude = workspace_root / ".claude" / "skills"
        _write_skill(global_root, "shared", description="global agents")
        _write_skill(global_claude, "shared", description="global claude")
        _write_skill(global_claude, "claude-global", description="global claude only")
        _write_skill(workspace_agents, "shared", description="workspace agents")
        _write_skill(workspace_agents, "claude-global", description="workspace agents")
        _write_skill(workspace_claude, "claude-global", description="workspace claude")
        _write_skill(workspace_claude, "claude-workspace", description="workspace claude only")

        with patch.dict(os.environ, {"LING_CLAUDE_SKILLS": ""}):
            disabled = load_skills(
                builtin,
                workspace_root,
                global_root=global_root,
                global_claude_root=global_claude,
                workspace_claude_root=workspace_claude,
            )
        assert {skill.name: skill.description for skill in disabled.skills} == {
            "shared": "global agents",
            "claude-global": "workspace agents",
        }
        assert global_claude not in disabled.roots
        assert workspace_claude not in disabled.roots

        with patch.dict(os.environ, {"LING_CLAUDE_SKILLS": "1"}):
            enabled = load_skills(
                builtin,
                workspace_root,
                global_root=global_root,
                global_claude_root=global_claude,
                workspace_claude_root=workspace_claude,
            )
        descriptions = {skill.name: skill.description for skill in enabled.skills}
        assert descriptions["shared"] == "global agents"
        assert descriptions["claude-global"] == "global claude only"
        assert descriptions["claude-workspace"] == "workspace claude only"
        assert global_claude in enabled.roots
        assert workspace_claude in enabled.roots

        with patch.dict(os.environ, {"LING_CLAUDE_SKILLS": ""}):
            forced = load_skills(
                None,
                workspace_root,
                include_claude=True,
                global_claude_root=global_claude,
                workspace_claude_root=workspace_claude,
            )
        assert {skill.name for skill in forced.skills} == {
            "shared",
            "claude-global",
            "claude-workspace",
        }


def test_claude_skill_missing_root_and_invalid_file_are_tolerated() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace_root = root / "workspace"
        _write_skill(
            workspace_root / ".claude" / "skills",
            "broken",
            description="",
        )
        result = load_skills(
            None,
            workspace_root,
            include_claude=True,
            global_claude_root=root / "missing-global-claude",
            workspace_claude_root=workspace_root / ".claude" / "skills",
        )
        assert result.skills == ()
        assert any("description is required" in item for item in result.diagnostics)


def test_skill_result_reports_source_roots_for_read_permissions() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        builtin = root / "builtin"
        global_root = root / "global"
        workspace_root = root / "workspace"
        _write_skill(builtin, "builtin-skill")
        _write_skill(global_root, "global-skill")
        _write_skill(workspace_skills_root(workspace_root), "workspace-skill")

        result = load_skills(
            builtin,
            workspace_root,
            global_root=global_root,
            include_claude=False,
        )
        assert result.roots == (
            builtin,
            global_root,
            workspace_skills_root(workspace_root),
        )


def test_empty_skill_roots_and_non_skill_dirs_are_ignored() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        root.mkdir()
        (root / "empty-dir").mkdir()
        (root / "README.md").write_text("not a skill", encoding="utf-8")
        result = load_skills(root, Path(temp) / "workspace")
        assert result.skills == ()
        assert result.diagnostics == ()


def test_frontmatter_parses_shared_invocation_fields() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        _write_skill(
            root,
            "review",
            raw=(
                "---\n"
                "name: review\n"
                "description: Review code changes\n"
                "disable-model-invocation: \"true\"\n"
                "user-invocable: false\n"
                "argument-hint: '[path] [--fix]'\n"
                "allowed-tools:\n"
                "  - Read\n"
                "  - \"Grep\"\n"
                "  - Bash(git status:*)\n"
                "metadata:\n"
                "  ignored: value\n"
                "---\n\n"
                "Body\n"
            ),
        )
        result = load_skills(root, Path(temp) / "workspace")
        assert result.diagnostics == ()
        skill = result.skills[0]
        assert skill.disable_model_invocation is True
        assert skill.user_invocable is False
        assert skill.argument_hint == "[path] [--fix]"
        assert skill.allowed_tools == (
            "Read",
            "Grep",
            "Bash(git status:*)",
        )

        _write_skill(
            root,
            "inline",
            extra='allowed-tools: [Read, "Grep", Bash(git log:*)]\n',
        )
        inline = {
            skill.name: skill
            for skill in load_skills(root, Path(temp) / "workspace").skills
        }["inline"]
        assert inline.allowed_tools == ("Read", "Grep", "Bash(git log:*)")


def test_invalid_shared_frontmatter_fields_are_diagnosed() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        _write_skill(root, "bad-bool", extra="user-invocable: maybe\n")
        _write_skill(
            root,
            "bad-tools",
            extra="allowed-tools: [Read, (Bash]\n",
        )
        _write_skill(
            root,
            "unterminated",
            raw=(
                "---\n"
                "name: unterminated\n"
                "description: x\n"
                "allowed-tools: [\"Read]\n"
                "---\n"
                "Body\n"
            ),
        )
        result = load_skills(root, Path(temp) / "workspace")
        assert result.skills == ()
        joined = "\n".join(result.diagnostics)
        assert "invalid boolean for user-invocable" in joined
        assert "unbalanced brackets in allowed-tools" in joined
        assert "unterminated quote in allowed-tools" in joined


def test_disabled_model_skill_is_hidden_from_index_and_load_skill() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        _write_skill(root, "auto", description="Auto skill")
        _write_skill(
            root,
            "manual",
            description="Manual only",
            extra="disable-model-invocation: true\n",
        )
        _write_skill(
            root,
            "model-only",
            description="Model only",
            extra="user-invocable: false\n",
        )
        skills = load_skills(root, Path(temp) / "workspace").skills
        index = format_skills_index(skills)
        assert "- **auto** — Auto skill" in index
        assert "- **model-only** — Model only" in index
        assert "manual" not in index

        tools = create_skill_tools(skills)
        tool = tools[0]
        manual_result = tool.handler(
            _call("load_skill", {"name": "manual"}),
            CONTEXT,
        )
        assert manual_result.is_error is True
        manual_payload = json.loads(manual_result.output)
        assert manual_payload["ok"] is False
        assert "manual" not in manual_payload["available"]

        model_only = tool.handler(
            _call("load_skill", {"name": "model-only"}),
            CONTEXT,
        )
        assert isinstance(model_only, str)
        assert json.loads(model_only)["ok"] is True


def test_format_skill_prompt_supports_arguments_and_allowed_tools() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        skill = Skill(
            name="review",
            description="Review one file",
            body="Review $1 using $ARGUMENTS, then ${2}.",
            dir_path=(root / "review").resolve(),
            allowed_tools=("Read", "Grep"),
        )
        prompt = format_skill_prompt(skill, "file.py --fix")
        assert "Description: Review one file" in prompt
        assert "Allowed tools: Read, Grep" in prompt
        assert "Skill instructions:\nReview file.py using file.py --fix, then --fix." in prompt
        assert "User arguments:" not in prompt

        plain = Skill(
            name="plain",
            description="Plain skill",
            body="Do the work.",
            dir_path=(root / "plain").resolve(),
        )
        plain_prompt = format_skill_prompt(plain, "one two")
        assert "User arguments:\none two" in plain_prompt
        assert "Skill instructions:\nDo the work." in plain_prompt


def test_expand_skill_command_respects_reserved_and_invocation_boundaries() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        dir_path = (root / "review").resolve()
        skills = (
            Skill(
                name="review",
                description="Review",
                body="Review $ARGUMENTS.",
                dir_path=dir_path,
            ),
            Skill(
                name="quiet",
                description="Quiet",
                body="Quiet body.",
                dir_path=(root / "quiet").resolve(),
                disable_model_invocation=True,
            ),
            Skill(
                name="hidden",
                description="Hidden",
                body="Hidden body.",
                dir_path=(root / "hidden").resolve(),
                user_invocable=False,
            ),
        )
        expanded, matched = expand_skill_command("  /review src/app.py  ", skills)
        assert matched is not None and matched.name == "review"
        assert "Review src/app.py." in expanded
        assert "User arguments:" not in expanded

        quiet_expanded, quiet = expand_skill_command("/quiet", skills)
        assert quiet is not None and quiet.name == "quiet"
        assert "Quiet body." in quiet_expanded

        with pytest.raises(ValueError, match="not user-invocable"):
            expand_skill_command("/hidden", skills)

        for text in ("/compact now", "/unknown value", "plain /review"):
            unchanged, no_match = expand_skill_command(text, skills)
            assert unchanged == text
            assert no_match is None


def test_skill_to_payload_includes_invocation_metadata() -> None:
    skill = Skill(
        name="review",
        description="Review",
        body="Body",
        dir_path=Path("/tmp/review"),
        user_invocable=False,
        argument_hint="[path]",
        allowed_tools=("Read", "Grep"),
    )
    payload = skill_to_payload(skill)
    assert payload["user_invocable"] is False
    assert payload["argument_hint"] == "[path]"
    assert payload["allowed_tools"] == ["Read", "Grep"]


def test_skill_index_enforces_description_and_size_budgets() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "skills"
        _write_skill(root, "long", description="x" * 500)
        skills = load_skills(root, Path(temp) / "workspace").skills
        index = format_skills_index(skills)
        line = next(
            line for line in index.splitlines() if line.startswith("- **long**")
        )
        assert "…" in line
        assert len(line) <= len("- **long** — ") + 240

        many = tuple(
            Skill(
                name=f"skill-{index:02d}",
                description="description " * 30,
                body="body",
                dir_path=root / f"skill-{index:02d}",
            )
            for index in range(MAX_PROMPT_SKILLS + 10)
        )
        budgeted = format_skills_index(many)
        skill_lines = [
            line for line in budgeted.splitlines() if line.startswith("- **")
        ]
        assert len(skill_lines) <= MAX_PROMPT_SKILLS
        assert len(budgeted) <= MAX_PROMPT_SKILL_INDEX_CHARS

        small = format_skills_index(
            many,
            max_skills=3,
            max_description_chars=12,
            max_chars=260,
        )
        small_lines = [
            line for line in small.splitlines() if line.startswith("- **")
        ]
        assert 1 <= len(small_lines) <= 3
        assert len(small) <= 260
        assert all("…" in line for line in small_lines)


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__]))
