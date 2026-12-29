#!/usr/bin/env python3
"""Zero-dependency MCP stdio server for the Antigravity Telemetry Panel MCP App."""

from __future__ import annotations

import json
import os
import sys
import threading
from pathlib import Path
from typing import Any, Callable


PLUGIN_ROOT = Path(__file__).resolve().parent
if str(PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(PLUGIN_ROOT))

from telemetry.pricing import PricingCatalog  # noqa: E402
from telemetry.store import DEFAULT_REFRESH_MS, SettingsStore, TelemetryStore  # noqa: E402


HTML_PATH = Path(os.environ.get("TELEMETRY_PANEL_HTML") or (PLUGIN_ROOT / "panel.html"))
PRICING_PATH = PLUGIN_ROOT / "pricing.json"
USER_PRICING_PATH = PLUGIN_ROOT / "pricing.local.json"
ONLINE_PRICING_PATH = PLUGIN_ROOT / "online_prices.json"
SETTINGS_PATH = PLUGIN_ROOT / "settings.json"
ACTIVE_CONV_PATH = PLUGIN_ROOT / ".active_conv.json"
APP_DATA_DIR = Path(os.environ.get("ANTIGRAVITY_APP_DATA_DIR") or (Path.home() / ".gemini" / "antigravity"))
APP_URI = "ui://telemetry/panel.html"

PRICING_CATALOG = PricingCatalog(
    PRICING_PATH,
    ONLINE_PRICING_PATH,
    user_pricing_path=USER_PRICING_PATH,
)
SETTINGS_STORE = SettingsStore(SETTINGS_PATH)
TELEMETRY_STORE = TelemetryStore(
    APP_DATA_DIR,
    PRICING_CATALOG,
    SETTINGS_STORE,
    active_conv_path=ACTIVE_CONV_PATH,
)

_STDOUT_LOCK = threading.Lock()
_ASYNC_TOOLS = {"sync_online_pricing"}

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
                "statsRange": {"type": "string"},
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
        "name": "set_ui_preferences",
        "title": "保存界面个性化布局与预设",
        "description": "供用量监控面板持久化预设模板、模块顺序、显隐、子代理合并与预算提醒设置。",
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
                "includeSubagents": {"type": "boolean"},
                "lockSidePaneConv": {"type": "boolean"},
                "dailyBudgetCny": {"type": "number"},
                "turnBudgetCny": {"type": "number"},
            },
        },
        "_meta": {
            "ui": {"visibility": ["app"]},
        },
    },
    {
        "name": "save_model_pricing",
        "title": "保存模型单价与汇率",
        "description": "供用量监控面板保存当前模型的自定义单价与汇率到 pricing.local.json。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "modelKey": {"type": "string"},
                "inputPerM": {"type": "number"},
                "cacheReadPerM": {"type": "number"},
                "outputPerM": {"type": "number"},
                "contextWindow": {"type": "integer"},
                "usdToCny": {"type": "number"},
                "customRate": {"type": "boolean"},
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
        "name": "reset_model_pricing",
        "title": "恢复模型默认单价或自动实时汇率",
        "description": "供用量监控面板删除本地自定义模型覆盖或恢复自动实时汇率。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "modelKey": {"type": "string"},
                "resetCustomRate": {"type": "boolean"},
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
    line = (json.dumps(obj, ensure_ascii=True) + "\n").encode("utf-8")
    with _STDOUT_LOCK:
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()


def _tool_ok_payload(req_id: Any, text: str, structured: dict[str, Any]) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "result": {
            "content": [{"type": "text", "text": text}],
            "structuredContent": structured,
        },
    }


def handle_request(
    msg: dict[str, Any],
    *,
    emit: Callable[[dict[str, Any]], None] = send_msg,
) -> None:
    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}

    # Notifications have no id
    if req_id is None:
        return

    if method == "initialize":
        proto = params.get("protocolVersion") or "2024-11-05"
        emit({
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
        emit({"jsonrpc": "2.0", "id": req_id, "result": {}})
        return

    if method == "tools/list":
        emit({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
        return

    if method == "resources/list":
        emit({"jsonrpc": "2.0", "id": req_id, "result": {"resources": RESOURCES}})
        return

    if method == "resources/read":
        uri = params.get("uri")
        if uri == APP_URI and HTML_PATH.is_file():
            html = HTML_PATH.read_text(encoding="utf-8")
            emit({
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
            emit({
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
            emit(_tool_ok_payload(req_id, f"refreshIntervalMs={saved}", {"refreshIntervalMs": saved}))
            return
        if name == "set_ui_preferences":
            saved_prefs = SETTINGS_STORE.update_ui_preferences(args)
            emit(_tool_ok_payload(req_id, json.dumps(saved_prefs, ensure_ascii=True), {"uiPreferences": saved_prefs}))
            return
        if name == "save_model_pricing":
            res_obj = PRICING_CATALOG.save_override(args)
            emit(_tool_ok_payload(req_id, json.dumps(res_obj, ensure_ascii=True), res_obj))
            return
        if name == "reset_model_pricing":
            out: dict[str, Any] = {"ok": True}
            mk = str(args.get("modelKey") or "").strip()
            if mk:
                out.update(PRICING_CATALOG.delete_override(mk))
            if args.get("resetCustomRate"):
                rate_res = PRICING_CATALOG.reset_custom_rate()
                out["usdToCny"] = rate_res["usdToCny"]
                out["rateSource"] = rate_res["rateSource"]
                out["rateReset"] = True
            emit(_tool_ok_payload(req_id, json.dumps(out, ensure_ascii=True), out))
            return
        if name == "sync_online_pricing":
            res_obj = PRICING_CATALOG.sync_online(str(args.get("modelKey") or ""))
            emit(_tool_ok_payload(req_id, json.dumps(res_obj, ensure_ascii=True), res_obj))
            return
        if name in ("open_telemetry", "get_telemetry_snapshot"):
            snap = TELEMETRY_STORE.collect_snapshot(
                args.get("conversationId"),
                full_steps=bool(args.get("fullSteps")),
                stats_range=str(args.get("statsRange") or "today"),
            )
            summary = (
                f"{snap.get('turns', 0)}轮{snap.get('steps', 0)}步 · "
                f"上下文 {snap.get('ctxUsedTokens', 0)} ({snap.get('ctxPct', 0)}%) · "
                f"本次 ¥{snap.get('turnCostCny', 0)} / 会话 ¥{snap.get('sessionCostCny', 0)}"
                if not snap.get("empty")
                else "暂无会话记录"
            )
            emit(_tool_ok_payload(req_id, summary, snap))
            return

        emit({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32602, "message": f"Unknown tool: {name}"},
        })
        return

    emit({
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    })


def _dispatch_safe(msg: dict[str, Any]) -> None:
    try:
        handle_request(msg)
    except Exception as exc:
        if isinstance(msg, dict) and msg.get("id") is not None:
            send_msg({
                "jsonrpc": "2.0",
                "id": msg["id"],
                "error": {"code": -32603, "message": str(exc)},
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
        if (
            isinstance(msg, dict)
            and msg.get("method") == "tools/call"
            and (msg.get("params") or {}).get("name") in _ASYNC_TOOLS
        ):
            t = threading.Thread(target=_dispatch_safe, args=(msg,), daemon=True)
            t.start()
        else:
            _dispatch_safe(msg)


if __name__ == "__main__":
    main()
