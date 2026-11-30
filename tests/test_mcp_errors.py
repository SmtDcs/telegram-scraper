"""MCP tools must pass the real failure reason to the agent.

The MCP SDK replaces any uncaught exception with "Error executing tool <name>", which leaves
an agent unable to explain the problem (missing account, public group, no web preview).
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

import pytest
from mcp.server.mcpserver.exceptions import ToolError

import tgscrape.mcp_server as mcp_mod


def test_surface_errors_keeps_original_message():
    @mcp_mod._surface_errors
    async def boom() -> str:
        raise RuntimeError("No Telegram account configured. Add an account first.")

    with pytest.raises(ToolError) as excinfo:
        asyncio.run(boom())

    assert "No Telegram account configured" in str(excinfo.value)


def test_registered_tool_surfaces_service_error(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(
        mcp_mod,
        "_open_services",
        AsyncMock(side_effect=RuntimeError("No Telegram account configured. Add an account first.")),
    )

    with pytest.raises(ToolError) as excinfo:
        asyncio.run(mcp_mod.scrape_chat(target="@durov"))

    assert "No Telegram account configured" in str(excinfo.value)
