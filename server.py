#!/usr/bin/env python3
"""Zero-dependency MCP stdio server for the Antigravity Telemetry Panel MCP App."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any


PLUGIN_ROOT = Path(__file__).resolve().parent
if str(PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(PLUGIN_ROOT))

from telemetry.pricing import PricingCatalog  # noqa: E402
from telemetry.store import DEFAULT_REFRESH_MS, SettingsStore, TelemetryStore  # noqa: E402


HTML_PATH = Path(os.environ.get("TELEMETRY_PANEL_HTML") or (PLUGIN_ROOT / "panel.html"))
PRICING_PATH = PLUGIN_ROOT / "pricing.json"
ONLINE_PRICING_PATH = PLUGIN_ROOT / "online_prices.json"
SETTINGS_PATH = PLUGIN_ROOT / "settings.json"
APP_DATA_DIR = Path(os.environ.get("ANTIGRAVITY_APP_DATA_DIR") or (Path.home() / ".gemini" / "antigravity"))
APP_URI = "ui://telemetry/panel.html"

PRICING_CATALOG = PricingCatalog(PRICING_PATH, ONLINE_PRICING_PATH)
SETTINGS_STORE = SettingsStore(SETTINGS_PATH)
TELEMETRY_STORE = TelemetryStore(APP_DATA_DIR, PRICING_CATALOG, SETTINGS_STORE)

TOOLS = [
    {
        "name": "open_telemetry",
        "title": "用量监控",
        "description": "打开反重力实时用量监控面板，查看轮次步数、延迟、Token 速率、本次/会话缓存命中率、上下文占用和人民币费用估算。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "conversationId": {
                    "type": "string",
                    "description": "可选：指定要查看的会话 ID，留空默认显示最近活跃的会话。",
                }
            },
        },
        "_meta": {
            "ui": {"resourceUri": APP_URI},
            "com.google.antigravity/ui": {
                "entrypoints": [
                    {"type": "aux_pane", "title": "用量监控"},
                    {"type": "global", "title": "用量监控"},
                ]
            },
        },
    },
    {
        "name": "get_telemetry_snapshot",
        "title": "获取实时用量快照",
        "description": "供用量监控面板内部刷新调用。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "conversationId": {"type": "string"},
                "fullSteps": {"type": "boolean"},
                "stepsLimit": {"type": "integer"},
            },
        },
        "_meta": {
            "ui": {"visibility": ["app"]},
        },
    },
    {
        "name": "set_refresh_interval",
        "title": "保存刷新间隔设置",
        "description": "供用量监控面板持久化自动刷新间隔（500ms - 60000ms）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "refreshIntervalMs": {"type": "integer"},
            },
            "required": ["refreshIntervalMs"],
        },
        "_meta": {
            "ui": {"visibility": ["app"]},
        },
    },
    {
        "name": "set_visible_sections",
        "title": "保存面板显示模块配置",
        "description": "供用量监控面板持久化各模块显示开关及每页条数设置。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "visibleSections": {"type": "object"},
                "pageSize": {"type": "integer"},
            },
        },
        "_meta": {
            "ui": {"visibility": ["app"]},
        },
    },
    {
        "name": "set_ui_preferences",
        "title": "保存界面个性化布局与预设",
        "description": "供用量监控面板持久化预设模板、模块顺序、显隐与信息密度设置。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "preset": {"type": "string"},
                "moduleOrder": {"type": "array"},
                "visibleSections": {"type": "object"},
                "showPriceSub": {"type": "boolean"},
                "showTokenSplit": {"type": "boolean"},
                "recordCols": {"type": "string"},
                "cardStyle": {"type": "string"},
                "pageSize": {"type": "integer"},
            },
        },
        "_meta": {
            "ui": {"visibility": ["app"]},
        },
    },
    {
        "name": "save_model_pricing",
        "title": "保存模型单价与汇率",
        "description": "供用量监控面板保存当前模型的自定义单价与汇率到 pricing.json。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "modelKey": {"type": "string"},
                "inputPerM": {"type": "number"},
                "cacheReadPerM": {"type": "number"},
                "outputPerM": {"type": "number"},
                "contextWindow": {"type": "integer"},
                "usdToCny": {"type": "number"},
                "providerName": {"type": "string"},
                "providerOfficial": {"type": "boolean"},
                "tiers": {"type": "array"},
            },
        },
        "_meta": {
            "ui": {"visibility": ["app"]},
        },
    },
    {
        "name": "sync_online_pricing",
        "title": "同步在线公开模型价格与实时汇率",
        "description": "供用量监控面板从 OpenRouter/LiteLLM 拉取最新公开 API 价格和实时 USD/CNY 汇率，并查询当前模型匹配结果。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "modelKey": {"type": "string"},
            },
        },
        "_meta": {
            "ui": {"visibility": ["app"]},
        },
    },
]

RESOURCES = [
    {
        "uri": APP_URI,
        "name": "Telemetry Panel",
        "mimeType": "text/html;profile=mcp-app",
        "_meta": {"ui": {"prefersBorder": False}},
    }
]


def send_msg(obj: dict[str, Any]) -> None:
    line = json.dumps(obj, ensure_ascii=True) + "\n"
    sys.stdout.buffer.write(line.encode("utf-8"))
    sys.stdout.buffer.flush()


def _tool_ok(req_id: Any, text: str, structured: dict[str, Any]) -> None:
    send_msg({
        "jsonrpc": "2.0",
        "id": req_id,
        "result": {
            "content": [{"type": "text", "text": text}],
            "structuredContent": structured,
        },
    })


def handle_request(msg: dict[str, Any]) -> None:
    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}

    # Notifications have no id
    if req_id is None:
        return

    if method == "initialize":
        proto = params.get("protocolVersion") or "2024-11-05"
        send_msg({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": proto,
                "capabilities": {"tools": {}, "resources": {}},
                "serverInfo": {"name": "telemetry-panel", "version": "2.0.0"},
            },
        })
        return

    if method == "ping":
        send_msg({"jsonrpc": "2.0", "id": req_id, "result": {}})
        return

    if method == "tools/list":
        send_msg({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
        return

    if method == "resources/list":
        send_msg({"jsonrpc": "2.0", "id": req_id, "result": {"resources": RESOURCES}})
        return

    if method == "resources/read":
        uri = params.get("uri")
        if uri == APP_URI and HTML_PATH.is_file():
            html = HTML_PATH.read_text(encoding="utf-8")
            send_msg({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "contents": [
                        {
                            "uri": APP_URI,
                            "mimeType": "text/html;profile=mcp-app",
                            "text": html,
                            "_meta": {"ui": {"prefersBorder": False}},
                        }
                    ]
                },
            })
        else:
            send_msg({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32602, "message": f"Resource not found: {uri}"},
            })
        return

    if method == "tools/call":
        name = params.get("name")
        args = params.get("arguments") or {}
        if name == "set_refresh_interval":
            saved = SETTINGS_STORE.set_refresh_interval_ms(int(args.get("refreshIntervalMs") or DEFAULT_REFRESH_MS))
            _tool_ok(req_id, f"refreshIntervalMs={saved}", {"refreshIntervalMs": saved})
            return
        if name == "set_visible_sections":
            saved_prefs = SETTINGS_STORE.update_ui_preferences(args)
            legacy = {"visibleSections": saved_prefs["visibleSections"], "pageSize": saved_prefs["pageSize"]}
            _tool_ok(req_id, json.dumps(legacy, ensure_ascii=True), {**legacy, "uiPreferences": saved_prefs})
            return
        if name == "set_ui_preferences":
            saved_prefs = SETTINGS_STORE.update_ui_preferences(args)
            _tool_ok(req_id, json.dumps(saved_prefs, ensure_ascii=True), {"uiPreferences": saved_prefs})
            return
        if name == "save_model_pricing":
            res_obj = PRICING_CATALOG.save_override(args)
            _tool_ok(req_id, json.dumps(res_obj, ensure_ascii=True), res_obj)
            return
        if name == "sync_online_pricing":
            res_obj = PRICING_CATALOG.sync_online(str(args.get("modelKey") or ""))
            _tool_ok(req_id, json.dumps(res_obj, ensure_ascii=True), res_obj)
            return
        if name in ("open_telemetry", "get_telemetry_snapshot"):
            raw_limit = args.get("stepsLimit")
            parsed_limit = int(raw_limit) if isinstance(raw_limit, (int, float)) and raw_limit > 0 else None
            snap = TELEMETRY_STORE.collect_snapshot(
                args.get("conversationId"),
                full_steps=bool(args.get("fullSteps")),
                steps_limit=parsed_limit,
            )
            summary = (
                f"{snap.get('turns', 0)}轮{snap.get('steps', 0)}步 · "
                f"上下文 {snap.get('ctxUsedTokens', 0)} ({snap.get('ctxPct', 0)}%) · "
                f"本次 ¥{snap.get('turnCostCny', 0)} / 会话 ¥{snap.get('sessionCostCny', 0)}"
                if not snap.get("empty")
                else "暂无会话记录"
            )
            _tool_ok(req_id, summary, snap)
            return

        send_msg({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32602, "message": f"Unknown tool: {name}"},
        })
        return

    send_msg({
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    })


def main() -> None:
    for raw_line in sys.stdin.buffer:
        line = raw_line.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        try:
            handle_request(msg)
        except Exception as exc:
            if isinstance(msg, dict) and msg.get("id") is not None:
                send_msg({
                    "jsonrpc": "2.0",
                    "id": msg["id"],
                    "error": {"code": -32603, "message": str(exc)},
                })


if __name__ == "__main__":
    main()
