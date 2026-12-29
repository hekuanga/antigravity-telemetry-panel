"""Offline standard-library unit tests for server JSON-RPC dispatch and split sync/lookup pricing API."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch


REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import server  # noqa: E402
from telemetry.pricing import PricingCatalog  # noqa: E402
from telemetry.store import SettingsStore, TelemetryStore  # noqa: E402


class ServerRpcDispatchTests(unittest.TestCase):
    def _dispatch(self, msg: dict[str, Any]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        server.handle_request(msg, emit=out.append)
        return out

    def test_protocol_handshake_tools_schema_and_errors(self) -> None:
        init_res = self._dispatch({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}})
        self.assertEqual(len(init_res), 1)
        self.assertEqual(init_res[0]["result"]["protocolVersion"], "2025-03-26")
        self.assertEqual(init_res[0]["result"]["serverInfo"]["name"], "telemetry-panel")

        # Notifications produce no response
        self.assertEqual(self._dispatch({"jsonrpc": "2.0", "method": "notifications/initialized"}), [])

        ping_res = self._dispatch({"jsonrpc": "2.0", "id": 2, "method": "ping"})
        self.assertEqual(ping_res[0]["result"], {})

        tools_res = self._dispatch({"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
        tools = {t["name"]: t for t in tools_res[0]["result"]["tools"]}
        self.assertNotIn("set_visible_sections", tools)
        snap_props = tools["get_telemetry_snapshot"]["inputSchema"]["properties"]
        self.assertNotIn("stepsLimit", snap_props)

        unknown_method = self._dispatch({"jsonrpc": "2.0", "id": 4, "method": "nonexistent/method"})
        self.assertEqual(unknown_method[0]["error"]["code"], -32601)

    def test_resources_and_tool_calls_with_isolated_stores(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_html = root / "panel.html"
            fake_html.write_text("<html><body>ok</body></html>", encoding="utf-8")

            cat = PricingCatalog(root / "pricing.json", root / "online.json")
            settings = SettingsStore(root / "settings.json")
            store = TelemetryStore(root, cat, settings)

            with (
                patch.object(server, "HTML_PATH", fake_html),
                patch.object(server, "PRICING_CATALOG", cat),
                patch.object(server, "SETTINGS_STORE", settings),
                patch.object(server, "TELEMETRY_STORE", store),
            ):
                res_list = self._dispatch({"jsonrpc": "2.0", "id": 10, "method": "resources/list"})
                self.assertEqual(res_list[0]["result"]["resources"][0]["uri"], server.APP_URI)

                res_ok = self._dispatch({"jsonrpc": "2.0", "id": 11, "method": "resources/read", "params": {"uri": server.APP_URI}})
                self.assertEqual(res_ok[0]["result"]["contents"][0]["text"], "<html><body>ok</body></html>")

                res_miss = self._dispatch({"jsonrpc": "2.0", "id": 12, "method": "resources/read", "params": {"uri": "ui://missing"}})
                self.assertEqual(res_miss[0]["error"]["code"], -32602)

                interval_res = self._dispatch({
                    "jsonrpc": "2.0",
                    "id": 13,
                    "method": "tools/call",
                    "params": {"name": "set_refresh_interval", "arguments": {"refreshIntervalMs": 100}},
                })
                self.assertEqual(interval_res[0]["result"]["structuredContent"]["refreshIntervalMs"], 500)

                prefs_res = self._dispatch({
                    "jsonrpc": "2.0",
                    "id": 14,
                    "method": "tools/call",
                    "params": {"name": "set_ui_preferences", "arguments": {"preset": "minimal", "pageSize": 12}},
                })
                self.assertEqual(prefs_res[0]["result"]["structuredContent"]["uiPreferences"]["preset"], "minimal")

                pricing_res = self._dispatch({
                    "jsonrpc": "2.0",
                    "id": 15,
                    "method": "tools/call",
                    "params": {
                        "name": "save_model_pricing",
                        "arguments": {"modelKey": "gpt-test", "inputPerM": 2.5, "cacheReadPerM": 0.25, "outputPerM": 10.0, "usdToCny": 7.1, "customRate": True},
                    },
                })
                self.assertTrue(pricing_res[0]["result"]["structuredContent"]["ok"])

                reset_res = self._dispatch({
                    "jsonrpc": "2.0",
                    "id": 155,
                    "method": "tools/call",
                    "params": {
                        "name": "reset_model_pricing",
                        "arguments": {"modelKey": "gpt-test", "resetCustomRate": True},
                    },
                })
                reset_sc = reset_res[0]["result"]["structuredContent"]
                self.assertTrue(reset_sc["deleted"])
                self.assertTrue(reset_sc["rateReset"])

                snap_res = self._dispatch({
                    "jsonrpc": "2.0",
                    "id": 16,
                    "method": "tools/call",
                    "params": {"name": "open_telemetry", "arguments": {}},
                })
                sc = snap_res[0]["result"]["structuredContent"]
                self.assertTrue(sc["empty"])
                self.assertEqual(sc["refreshIntervalMs"], 500)
                self.assertEqual(sc["uiPreferences"]["pageSize"], 12)

                bad_tool = self._dispatch({
                    "jsonrpc": "2.0",
                    "id": 17,
                    "method": "tools/call",
                    "params": {"name": "set_visible_sections", "arguments": {}},
                })
                self.assertEqual(bad_tool[0]["error"]["code"], -32602)

    def test_pricing_sync_catalog_and_lookup_providers_split(self) -> None:
        responses = {
            "https://open.er-api.com/v6/latest/USD": {"rates": {"CNY": 7.18}},
            "https://openrouter.ai/api/v1/models": {
                "data": [
                    {
                        "id": "anthropic/claude-sonnet-4",
                        "context_length": 200000,
                        "pricing": {"prompt": "0.000003", "completion": "0.000015", "input_cache_read": "0.0000003"},
                    }
                ]
            },
            "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json": {},
            "https://openrouter.ai/api/v1/models/anthropic/claude-sonnet-4/endpoints": {
                "data": {
                    "endpoints": [
                        {
                            "provider_name": "Anthropic",
                            "tag": "anthropic",
                            "context_length": 200000,
                            "pricing": {"prompt": "0.000003", "completion": "0.000015", "input_cache_read": "0.0000003"},
                        }
                    ]
                }
            },
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat = PricingCatalog(
                root / "pricing.json",
                root / "online.json",
                fetcher=lambda url, _t: responses[url],
            )
            summary, _ = cat.sync_catalog()
            self.assertTrue(summary["ok"])
            self.assertEqual(summary["count"], 1)

            matched = cat.lookup_providers("claude-sonnet-4-thinking")
            self.assertIsNotNone(matched)
            assert matched is not None
            self.assertEqual(matched["providerName"], "Anthropic")
            self.assertTrue(matched["providerOfficial"])


if __name__ == "__main__":
    unittest.main()
