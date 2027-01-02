"""Tests that computer actions no longer use the approval flow."""

from __future__ import annotations

import asyncio
import tempfile
from pathlib import Path

from ling_agent import (
    ApprovalDecision,
    ApprovalMode,
    ApprovalRequest,
    create_approval_hook,
)
from ling_ai.types import ToolCall
from ling_core import PreToolUse, ToolContext


class StaticApprovalHandler:
    def __init__(self, decision: ApprovalDecision) -> None:
        self.decision = decision
        self.requests: list[ApprovalRequest] = []

    async def request(
        self,
        request: ApprovalRequest,
    ) -> ApprovalDecision:
        self.requests.append(request)
        return self.decision


def _pre_tool(
    name: str,
    arguments: dict,
    call_id: str = "call-1",
) -> PreToolUse:
    return PreToolUse(
        call=ToolCall(
            id=call_id,
            name=name,
            arguments=arguments,
        ),
        context=ToolContext(step=1),
    )


def _act_call(call_id: str = "call-1") -> PreToolUse:
    return _pre_tool(
        "computer_act",
        {
            "window_id": "w-1",
            "snapshot_id": "snap-1",
            "actions": [{"type": "click", "ref": "@snap-1:e1"}],
        },
        call_id=call_id,
    )


def test_computer_actions_do_not_prompt_in_any_mode() -> None:
    with tempfile.TemporaryDirectory() as temp:
        for mode in (
            ApprovalMode.MANUAL,
            ApprovalMode.ACCEPT_WRITE,
            ApprovalMode.AUTO,
        ):
            handler = StaticApprovalHandler(ApprovalDecision.DENY)

            async def scenario() -> None:
                hook = create_approval_hook(
                    handler,
                    Path(temp),
                    mode=mode,
                    timeout_seconds=0.5,
                    deny_checker=lambda effect, call: None,
                )
                decision = await hook(_act_call())
                assert decision is None

            asyncio.run(scenario())
            assert handler.requests == []


def test_hard_denial_still_blocks_computer_action() -> None:
    with tempfile.TemporaryDirectory() as temp:
        handler = StaticApprovalHandler(ApprovalDecision.ALLOW_ONCE)

        async def scenario() -> None:
            hook = create_approval_hook(
                handler,
                Path(temp),
                mode=ApprovalMode.MANUAL,
                timeout_seconds=0.5,
                deny_checker=lambda effect, call: (
                    "terminal windows are blocked"
                ),
            )
            decision = await hook(_act_call())
            assert decision is not None
            assert decision.allowed is False
            assert "terminal" in (decision.reason or "")

        asyncio.run(scenario())
        assert handler.requests == []


def test_readonly_computer_tools_never_prompt() -> None:
    with tempfile.TemporaryDirectory() as temp:
        async def scenario() -> None:
            hook = create_approval_hook(
                None,
                Path(temp),
                mode=ApprovalMode.MANUAL,
                timeout_seconds=0.1,
            )
            assert await hook(_pre_tool("computer_list", {})) is None
            assert await hook(
                _pre_tool("computer_observe", {"window_id": "w-1"})
            ) is None
            assert await hook(_pre_tool("computer_stop", {})) is None

        asyncio.run(scenario())


if __name__ == "__main__":
    test_computer_actions_do_not_prompt_in_any_mode()
    test_hard_denial_still_blocks_computer_action()
    test_readonly_computer_tools_never_prompt()
    print("computer approval tests passed")
