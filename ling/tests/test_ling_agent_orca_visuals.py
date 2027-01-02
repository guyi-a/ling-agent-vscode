"""Tests for Orca packaged chat visuals support."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
from pathlib import Path
from unittest.mock import patch

import pytest

from ling_agent import (
    CodingAgent,
    FilesystemWriteEffect,
    Skill,
    Workspace,
    WorkspacePathError,
    build_system_prompt,
    create_file_tools,
    create_mutation_tools,
    create_skill_tools,
    derive_effect,
    load_skills,
    skill_available_on_surface,
)
from ling_agent.orca import (
    ORCA_CHAT_SCRATCH_DIR_ENV,
    ORCA_SKILLS_ROOT_ENV,
    ORCA_VISUALS_SKILL_NAME,
    orca_visuals_context,
)
from ling_ai.types import Model, ToolCall
from ling_core import ToolContext

CONTEXT = ToolContext(step=1)
MODEL = Model(
    id="test-model",
    provider="test",
    api="openai-completions",
)


def _write_orca_skill(root: Path) -> Path:
    skill_dir = root / ORCA_VISUALS_SKILL_NAME
    skill_dir.mkdir(parents=True, exist_ok=True)
    (skill_dir / "SKILL.md").write_text(
        "---\n"
        "name: orca-chat-visuals\n"
        "description: Show a chart or diagram in this Orca chat as HTML.\n"
        "  Only available when the ORCA_CHAT_SCRATCH_DIR environment variable\n"
        "  is set.\n"
        "user-invocable: false\n"
        "---\n\n"
        "# Visuals\n\n"
        "Save the HTML file in the scratch folder, then emit the visual "
        "directive.\n",
        encoding="utf-8",
    )
    return skill_dir


def _orf_env(root: Path, *, scratch: bool = True) -> tuple[Path, Path, dict[str, str]]:
    skills_root = root / "OrcaResources" / "native-chat-visuals" / "skills"
    _write_orca_skill(skills_root)
    scratch_dir = root / "user-data" / "chat-scratch" / ("a" * 32)
    if scratch:
        scratch_dir.mkdir(parents=True, exist_ok=True)
    env = {
        "LING_SURFACE": "orca",
        ORCA_SKILLS_ROOT_ENV: str(skills_root),
        ORCA_CHAT_SCRATCH_DIR_ENV: str(scratch_dir) if scratch else "",
        "LING_GLOBAL_SKILLS_ALLOW": "",
        "LING_GLOBAL_SKILLS_DENY": "",
        "LING_CLAUDE_SKILLS": "0",
    }
    return skills_root, scratch_dir, env


def test_orca_skill_loader_parses_multiline_description_and_availability() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        workspace = root / "workspace"
        workspace.mkdir()
        skills_root, scratch_dir, env = _orf_env(root)

        with patch.dict(os.environ, env):
            context = orca_visuals_context(create_scratch=True)
            assert context.enabled
            assert context.skills_root == skills_root.resolve()
            assert context.scratch_dir == scratch_dir.resolve()

            result = load_skills(None, workspace, orca_root=skills_root)
            assert [skill.name for skill in result.skills] == [
                ORCA_VISUALS_SKILL_NAME
            ]
            skill = result.skills[0]
            assert "Only available when the" in skill.description
            assert "ORCA_CHAT_SCRATCH_DIR" in skill.description
            assert skill.user_invocable is False
            assert skill_available_on_surface(ORCA_VISUALS_SKILL_NAME, "orca")
            assert not skill_available_on_surface(
                ORCA_VISUALS_SKILL_NAME,
                "vscode",
            )
            assert result.roots[0] == skills_root.resolve()

            tools = create_skill_tools(result.skills)
            payload = json.loads(
                tools[0].handler(
                    ToolCall(
                        id="call-1",
                        name="load_skill",
                        arguments={"name": ORCA_VISUALS_SKILL_NAME},
                    ),
                    CONTEXT,
                )
            )
            assert payload["ok"] is True
            assert payload["user_invocable"] is False
            assert "scratch folder" in payload["body"]

        with patch.dict(
            os.environ,
            {
                **env,
                ORCA_CHAT_SCRATCH_DIR_ENV: "",
            },
        ):
            assert not orca_visuals_context().enabled
            assert not skill_available_on_surface(
                ORCA_VISUALS_SKILL_NAME,
                "orca",
            )


def test_orca_packaged_skill_precedence() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace = root / "workspace"
        workspace.mkdir()
        orca_root = root / "orca"
        _write_orca_skill(orca_root)
        global_root = root / "global"
        global_root.mkdir()
        (global_root / ORCA_VISUALS_SKILL_NAME).mkdir()
        (global_root / ORCA_VISUALS_SKILL_NAME / "SKILL.md").write_text(
            "---\nname: orca-chat-visuals\ndescription: Global copy\n---\n\nGlobal.\n",
            encoding="utf-8",
        )
        builtin = root / "builtin"
        builtin.mkdir()
        result = load_skills(
            builtin,
            workspace,
            orca_root=orca_root,
            global_root=global_root,
        )
        skill = next(
            item
            for item in result.skills
            if item.name == ORCA_VISUALS_SKILL_NAME
        )
        assert skill.description.startswith("Show a chart or diagram")
        assert "Global copy" not in skill.description


def test_workspace_extra_write_roots_are_strictly_bounded() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace_root = root / "workspace"
        workspace_root.mkdir()
        scratch = root / "user-data" / "chat-scratch" / ("b" * 32)
        scratch.mkdir(parents=True)
        outside = root / "outside"
        outside.mkdir()
        workspace = Workspace(workspace_root, extra_write_roots=[scratch])

        target = scratch / "diagram.html"
        output = workspace.write_text(str(target), "<html>one</html>")
        assert target.read_text(encoding="utf-8") == "<html>one</html>"
        assert target.resolve().as_posix() in output

        edited = workspace.replace_text(
            str(target),
            "one",
            "two",
        )
        assert target.read_text(encoding="utf-8") == "<html>two</html>"
        assert target.resolve().as_posix() in edited

        outside_target = outside / "escape.html"
        with pytest.raises(WorkspacePathError):
            workspace.write_text(str(outside_target), "no")
        with pytest.raises(WorkspacePathError):
            workspace.write_text("../escape.html", "no")
        with pytest.raises(WorkspacePathError):
            workspace.replace_text(str(outside_target), "a", "b")

        link = scratch / "outside-link"
        try:
            os.symlink(outside, link)
        except (OSError, NotImplementedError):
            pass
        else:
            with pytest.raises(WorkspacePathError):
                workspace.write_text(str(link / "escape.html"), "no")

        assert "two" in workspace.read_absolute_text(
            str(target),
            allowed_roots=[scratch],
        )
        with pytest.raises(WorkspacePathError):
            workspace.read_absolute_text(str(target))

        read_tools = create_file_tools(
            workspace,
            extra_read_roots=(scratch,),
        )
        read_output = read_tools[0].handler(
            ToolCall(
                id="call-read",
                name="read_file",
                arguments={"path": str(target)},
            ),
            CONTEXT,
        )
        assert "two" in read_output

        tools = create_mutation_tools(workspace)
        write_tool = next(
            tool for tool in tools if tool.definition.name == "write_file"
        )
        created = scratch / "new.html"
        result = write_tool.handler(
            ToolCall(
                id="call-write",
                name="write_file",
                arguments={
                    "path": str(created),
                    "content": "<html>new</html>",
                },
            ),
            CONTEXT,
        )
        assert result.is_error is False
        assert created.read_text(encoding="utf-8") == "<html>new</html>"

        with pytest.raises(WorkspacePathError):
            write_tool.handler(
                ToolCall(
                    id="call-write-outside",
                    name="write_file",
                    arguments={
                        "path": str(outside / "bad.html"),
                        "content": "no",
                    },
                ),
                CONTEXT,
            )

        effect = derive_effect(
            ToolCall(
                id="call-effect",
                name="write_file",
                arguments={"path": str(target), "content": "<html>"},
            ),
            workspace,
        )
        assert isinstance(effect, FilesystemWriteEffect)
        assert effect.path == target.resolve()

        with pytest.raises(WorkspacePathError):
            derive_effect(
                ToolCall(
                    id="call-effect-outside",
                    name="write_file",
                    arguments={"path": str(outside_target), "content": "no"},
                ),
                workspace,
            )


def test_orca_prompt_adds_visual_policy_only_when_available() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        (root / "workspace").mkdir()
        workspace = Workspace(root / "workspace")
        skills_root, scratch_dir, env = _orf_env(root)
        skills = (
            Skill(
                name=ORCA_VISUALS_SKILL_NAME,
                description="Orca visuals",
                body="Body",
                dir_path=skills_root / ORCA_VISUALS_SKILL_NAME,
                user_invocable=False,
            ),
            Skill(
                name="inline-visualization",
                description="Ling diagram",
                body="Body",
                dir_path=root,
            ),
        )

        with patch.dict(os.environ, env):
            prompt = build_system_prompt(workspace, skills=skills)
        assert "## Orca chat visuals" in prompt.system_prompt
        assert str(scratch_dir.resolve()) in prompt.system_prompt
        assert 'load_skill(name="orca-chat-visuals")' in prompt.system_prompt
        assert '::orca-visual{file="<name>.html" title="..."}' in prompt.system_prompt
        assert "orca-visuals" in prompt.sources
        assert "## Inline visualization" not in prompt.system_prompt

        with patch.dict(
            os.environ,
            {
                **env,
                ORCA_CHAT_SCRATCH_DIR_ENV: "",
            },
        ):
            prompt = build_system_prompt(workspace, skills=skills)
        assert "## Orca chat visuals" not in prompt.system_prompt
        assert "orca-chat-visuals" not in prompt.system_prompt
        assert "orca-visuals" not in prompt.sources

        with patch.dict(
            os.environ,
            {
                **env,
                "LING_SURFACE": "vscode",
            },
        ):
            prompt = build_system_prompt(workspace, skills=skills)
        assert "## Orca chat visuals" not in prompt.system_prompt
        assert "orca-chat-visuals" not in prompt.system_prompt
        assert "## Inline visualization" in prompt.system_prompt


def test_coding_agent_wires_orca_visual_skill_and_scratch() -> None:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        workspace = root / "workspace"
        workspace.mkdir()
        skills_root, scratch_dir, env = _orf_env(root)

        def unused_stream(*args, **kwargs):
            raise AssertionError("stream should not be called")

        with patch.dict(os.environ, env):
            agent = CodingAgent(
                model=MODEL,
                stream_fn=unused_stream,
                workspace_root=workspace,
                storage_root=root / "state",
            )

            async def inspect() -> None:
                try:
                    assert any(
                        skill.name == ORCA_VISUALS_SKILL_NAME
                        for skill in agent.skills
                    )
                    assert any(
                        skill.name == ORCA_VISUALS_SKILL_NAME
                        for skill in agent._skills_for_surface()
                    )
                    assert scratch_dir.resolve() in agent.workspace.extra_write_roots
                    assert scratch_dir.resolve() in agent._extra_read_roots
                    tools = await agent._create_tools_async()
                    names = {tool.definition.name for tool in tools}
                    assert "write_file" in names
                    assert "load_skill" in names
                    agent.workspace.write_text(
                        str(scratch_dir / "flow.html"),
                        "<html></html>",
                    )
                finally:
                    await agent.close()

            asyncio.run(inspect())


def test_session_service_lists_and_loads_orca_visual_skill() -> None:
    from ling_rpc.sessions import SessionService

    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        workspace = root / "workspace"
        workspace.mkdir()
        _, _, env = _orf_env(root)

        async def emit(_event: dict) -> None:
            return None

        async def scenario() -> None:
            with patch.dict(
                os.environ,
                {
                    **env,
                    "LING_SKILLS_ROOT": "",
                    "LING_GLOBAL_SKILLS_ROOT": "",
                },
            ):
                service = SessionService(
                    emit,
                    model=MODEL,
                    stream_fn=None,
                    storage_root=root / "state",
                )
                try:
                    listed = await service.skills_list(str(workspace))
                    names = [
                        item["name"] for item in listed["skills"]
                    ]
                    assert ORCA_VISUALS_SKILL_NAME in names
                    loaded = await service.skills_load(
                        str(workspace),
                        ORCA_VISUALS_SKILL_NAME,
                    )
                    assert loaded["ok"] is True
                    assert loaded["user_invocable"] is False
                finally:
                    await service.close()

        asyncio.run(scenario())


if __name__ == "__main__":
    test_orca_skill_loader_parses_multiline_description_and_availability()
    test_orca_packaged_skill_precedence()
    test_workspace_extra_write_roots_are_strictly_bounded()
    test_orca_prompt_adds_visual_policy_only_when_available()
    test_coding_agent_wires_orca_visual_skill_and_scratch()
    test_session_service_lists_and_loads_orca_visual_skill()
    print("all orca visuals tests passed")
