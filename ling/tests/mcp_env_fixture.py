"""Small stdio MCP server that reports inherited environment keys."""

from __future__ import annotations

import json
import os

from mcp.server.fastmcp import FastMCP

mcp = FastMCP("Ling MCP env fixture")

_CREDENTIAL_KEYS = (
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
)


@mcp.tool(description="Report whether credential environment variables leaked.")
def credential_env() -> str:
    return json.dumps(
        {
            "present": [key for key in _CREDENTIAL_KEYS if key in os.environ],
            "has_path": bool(os.environ.get("PATH")),
            "explicit": os.environ.get("MCP_EXPLICIT", ""),
        }
    )


if __name__ == "__main__":
    mcp.run(transport="stdio")
