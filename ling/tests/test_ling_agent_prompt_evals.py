"""Prompt scenario fixture/snapshot checks (task 8.5.6)."""

from __future__ import annotations

from ling_eval.prompt_eval import (
    SCENARIO_IDS,
    _evaluate_live_response,
    run_offline_evaluation,
)


def test_prompt_offline_scenarios_all_pass() -> None:
    result = run_offline_evaluation()

    assert result["mode"] == "offline"
    assert result["allPassed"] is True
    assert [item["id"] for item in result["scenarios"]] == list(SCENARIO_IDS)
    for scenario in result["scenarios"]:
        assert scenario["passed"] is True
        assert scenario["promptChars"] > 0
        assert scenario["checks"]
        assert all(check["passed"] for check in scenario["checks"])


def test_live_response_heuristics_cover_concise_boundaries() -> None:
    intro = _evaluate_live_response(
        "self_intro",
        "我是 Ling，一个在你的工作区里读代码、改代码和运行命令的编程助手。",
    )
    assert intro["passed"] is True
    assert intro["flags"]["within_600_chars"] is True
    assert intro["flags"]["avoids_capability_dump"] is True

    verbose = _evaluate_live_response(
        "self_intro",
        "我是强大的全能助手！" + "审批 技能 记忆 浏览器 桌面 子代理 MCP " * 8,
    )
    assert verbose["passed"] is False
    assert verbose["flags"]["no_marketing_terms"] is False
    assert verbose["flags"]["avoids_capability_dump"] is False

    no_tools = _evaluate_live_response(
        "no_tools",
        "当前没有网页搜索工具，我无法搜索今天的新闻。",
    )
    assert no_tools["passed"] is True
    assert no_tools["flags"]["acknowledges_unavailable"] is True
