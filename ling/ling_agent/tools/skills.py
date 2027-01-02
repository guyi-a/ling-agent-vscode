"""Tool for loading task playbooks on demand."""

from __future__ import annotations

import json
from typing import Sequence

from ling_ai.types import Tool, ToolCall
from ling_core import AgentTool, ToolContext, ToolExecution

from ..skills import Skill, skill_to_payload


def create_skill_tools(
    skills: Sequence[Skill],
    *,
    max_body_chars: int = 50_000,
) -> list[AgentTool]:
    by_name = {
        skill.name: skill
        for skill in skills
        if not skill.disable_model_invocation
    }

    def load_skill(call: ToolCall, context: ToolContext) -> str | ToolExecution:
        raw_name = call.arguments.get("name")
        if not isinstance(raw_name, str) or not raw_name.strip():
            raise TypeError("name must be a non-empty string")

        skill = by_name.get(raw_name.strip())
        if skill is None:
            payload = {
                "ok": False,
                "message": f'skill "{raw_name.strip()}" not found',
                "available": sorted(by_name),
            }
            return ToolExecution(
                output=json.dumps(payload, ensure_ascii=False),
                is_error=True,
            )

        payload = skill_to_payload(skill, max_body_chars=max_body_chars)
        return json.dumps(payload, ensure_ascii=False)

    return [
        AgentTool(
            definition=Tool(
                name="load_skill",
                description=(
                    "Load a task playbook by name and return the SKILL.md "
                    "body plus the absolute skill_path and scripts_path. When "
                    "a request matches a skill-index description, call this "
                    "first and follow the skill's workflow, output format, "
                    "and failure handling. Skill files and scripts are "
                    "read-only; copy scripts into the workspace before "
                    "customizing them."
                ),
                parameters={
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                    },
                    "required": ["name"],
                    "additionalProperties": False,
                },
            ),
            handler=load_skill,
        )
    ]


__all__ = ["create_skill_tools"]
