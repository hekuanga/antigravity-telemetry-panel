#!/usr/bin/env python3
"""Zero-dependency MCP stdio server for the Antigravity Telemetry Panel MCP App."""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any


PLUGIN_ROOT = Path(__file__).resolve().parent
if str(PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(PLUGIN_ROOT))

from telemetry.pricing import PricingCatalog, calc_cost_usd  # noqa: E402
from telemetry.timing import (  # noqa: E402
    compute_turn_metrics,
    file_sig,
    get_cached_transcript,
    load_json_safe,
    parse_iso_ts,
    read_transcript,
    save_json_safe,
)
HTML_PATH = Path(os.environ.get("TELEMETRY_PANEL_HTML") or (PLUGIN_ROOT / "panel.html"))
PRICING_PATH = PLUGIN_ROOT / "pricing.json"
ONLINE_PRICING_PATH = PLUGIN_ROOT / "online_prices.json"
SETTINGS_PATH = PLUGIN_ROOT / "settings.json"
APP_DATA_DIR = Path(os.environ.get("ANTIGRAVITY_APP_DATA_DIR") or (Path.home() / ".gemini" / "antigravity"))
BRAIN_DIR = APP_DATA_DIR / "brain"
CONV_DB_PATH = APP_DATA_DIR / "conversation_summaries.db"

APP_URI = "ui://telemetry/panel.html"
MIN_REFRESH_MS = 500
MAX_REFRESH_MS = 60000
DEFAULT_REFRESH_MS = 3000
DEFAULT_LITE_STEPS = 20

PRICING_CATALOG = PricingCatalog(PRICING_PATH, ONLINE_PRICING_PATH)

_TODAY_CACHE: dict[str, Any] = {"ts": 0.0, "sig": None, "data": None}
_TODAY_FILE_CACHE: dict[str, tuple[str, int, int, Any, Any, float, int, bool]] = {}
_SETTINGS_CACHE: dict[str, Any] = {"sig": None, "rev": 0, "data": {}}

ALL_MODULE_IDS = ("hero", "context", "session", "today", "records")

DEFAULT_VISIBLE_SECTIONS = {k: True for k in ALL_MODULE_IDS}

DEFAULT_UI_PREFS: dict[str, Any] = {
    "preset": "balanced",
    "moduleOrder": list(ALL_MODULE_IDS),
    "showPriceSub": False,
    "showTokenSplit": False,
    "recordCols": "compact",
    "cardStyle": "seamless",
}


def _normalize_module_order(raw_order: Any) -> list[str]:
    out: list[str] = []
    if isinstance(raw_order, list):
        for item in raw_order:
            k = str(item or "")
            if k in ALL_MODULE_IDS and k not in out:
                out.append(k)
    for k in ALL_MODULE_IDS:
        if k not in out:
            out.append(k)
    return out


def load_settings_cached() -> dict[str, Any]:
    sig = file_sig(SETTINGS_PATH, int(_SETTINGS_CACHE.get("rev") or 0))
    if sig[0] == 0:
        _SETTINGS_CACHE["sig"] = sig
        _SETTINGS_CACHE["data"] = {}
        return {}
    if _SETTINGS_CACHE.get("sig") == sig:
        return _SETTINGS_CACHE.get("data") or {}
    data = load_json_safe(SETTINGS_PATH, {})
    if not isinstance(data, dict):
        data = {}
    _SETTINGS_CACHE["sig"] = sig
    _SETTINGS_CACHE["data"] = data
    return data


def _save_settings_cached(cfg: dict[str, Any]) -> None:
    _SETTINGS_CACHE["rev"] = int(_SETTINGS_CACHE.get("rev") or 0) + 1
    _SETTINGS_CACHE["sig"] = None
    save_json_safe(SETTINGS_PATH, cfg)


def get_visible_sections() -> dict[str, bool]:
    cfg = load_settings_cached()
    raw = cfg.get("visibleSections") if isinstance(cfg, dict) else None
    out = dict(DEFAULT_VISIBLE_SECTIONS)
    if isinstance(raw, dict):
        for k in out:
            if k in raw:
                out[k] = bool(raw[k])
    return out


def get_page_size() -> int:
    cfg = load_settings_cached()
    try:
        ps = int(cfg.get("pageSize", 0))
    except Exception:
        ps = 0
    return 0 if ps <= 0 else max(4, min(50, ps))


def get_ui_preferences() -> dict[str, Any]:
    cfg = load_settings_cached()
    raw = cfg.get("uiPreferences") if isinstance(cfg, dict) else None
    prefs: dict[str, Any] = {
        **DEFAULT_UI_PREFS,
        "moduleOrder": list(DEFAULT_UI_PREFS["moduleOrder"]),
        "visibleSections": get_visible_sections(),
        "pageSize": get_page_size(),
    }
    if isinstance(raw, dict):
        preset = str(raw.get("preset") or "").strip()
        if preset in ("minimal", "balanced", "full", "custom"):
            prefs["preset"] = preset
        if "moduleOrder" in raw:
            prefs["moduleOrder"] = _normalize_module_order(raw.get("moduleOrder"))
        if "showPriceSub" in raw:
            prefs["showPriceSub"] = bool(raw["showPriceSub"])
        if "showTokenSplit" in raw:
            prefs["showTokenSplit"] = bool(raw["showTokenSplit"])
        rc = str(raw.get("recordCols") or "").strip()
        if rc in ("compact", "full"):
            prefs["recordCols"] = rc
        cs = str(raw.get("cardStyle") or "").strip()
        if cs in ("seamless", "cards"):
            prefs["cardStyle"] = cs
    return prefs


def set_ui_preferences(args: dict[str, Any]) -> dict[str, Any]:
    cfg = load_json_safe(SETTINGS_PATH, {})
    if not isinstance(cfg, dict):
        cfg = {}
    cur = get_ui_preferences()

    sections = args.get("visibleSections")
    if isinstance(sections, dict):
        vis = dict(cur["visibleSections"])
        for k in vis:
            if k in sections:
                vis[k] = bool(sections[k])
        cur["visibleSections"] = vis
        cfg["visibleSections"] = vis

    if args.get("pageSize") is not None:
        try:
            ps = int(args.get("pageSize"))
            clamped = 0 if ps <= 0 else max(4, min(50, ps))
            cur["pageSize"] = clamped
            cfg["pageSize"] = clamped
        except Exception:
            pass

    preset = str(args.get("preset") or "").strip()
    if preset in ("minimal", "balanced", "full", "custom"):
        cur["preset"] = preset
    if "moduleOrder" in args:
        cur["moduleOrder"] = _normalize_module_order(args.get("moduleOrder"))
    if "showPriceSub" in args:
        cur["showPriceSub"] = bool(args.get("showPriceSub"))
    if "showTokenSplit" in args:
        cur["showTokenSplit"] = bool(args.get("showTokenSplit"))
    rc = str(args.get("recordCols") or "").strip()
    if rc in ("compact", "full"):
        cur["recordCols"] = rc
    cs = str(args.get("cardStyle") or "").strip()
    if cs in ("seamless", "cards"):
        cur["cardStyle"] = cs

    cfg["uiPreferences"] = {
        "preset": cur["preset"],
        "moduleOrder": cur["moduleOrder"],
        "showPriceSub": cur["showPriceSub"],
        "showTokenSplit": cur["showTokenSplit"],
        "recordCols": cur["recordCols"],
        "cardStyle": cur["cardStyle"],
    }
    _save_settings_cached(cfg)
    return cur


def set_visible_sections(sections: dict[str, Any] | None = None, page_size: Any = None) -> dict[str, Any]:
    res = set_ui_preferences({"visibleSections": sections, "pageSize": page_size})
    return res["visibleSections"]


def get_refresh_interval_ms() -> int:
    cfg = load_settings_cached()
    try:
        ms = int(cfg.get("refreshIntervalMs", DEFAULT_REFRESH_MS))
    except Exception:
        ms = DEFAULT_REFRESH_MS
    return max(MIN_REFRESH_MS, min(MAX_REFRESH_MS, ms))


def set_refresh_interval_ms(ms: int) -> int:
    clamped = max(MIN_REFRESH_MS, min(MAX_REFRESH_MS, int(ms)))
    cfg = load_json_safe(SETTINGS_PATH, {})
    if not isinstance(cfg, dict):
        cfg = {}
    cfg["refreshIntervalMs"] = clamped
    _save_settings_cached(cfg)
    return clamped


def extract_title(entries: list[dict[str, Any]], conv_id: str) -> str:
    for item in entries:
        if item.get("type") == "USER_INPUT" and item.get("source") == "USER_EXPLICIT":
            text = str(item.get("content") or "")
            m = re.search(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", text, re.S)
            if m:
                text = m.group(1)
            text = re.sub(r"\s+", " ", text).strip()
            if text:
                return text[:26] + ("..." if len(text) > 26 else "")
    return conv_id[:8]


def _scan_brain_transcripts() -> list[tuple[str, Path, float, int, int]]:
    if not BRAIN_DIR.is_dir():
        return []
    found: list[tuple[str, Path, float, int, int]] = []
    try:
        with os.scandir(BRAIN_DIR) as it:
            for entry in it:
                if not entry.is_dir():
                    continue
                tx = Path(entry.path) / ".system_generated" / "logs" / "transcript.jsonl"
                try:
                    st = tx.stat()
                    found.append((entry.name, tx, float(st.st_mtime), int(st.st_mtime_ns), int(st.st_size)))
                except Exception:
                    continue
    except Exception:
        return []
    found.sort(key=lambda x: x[2], reverse=True)
    return found


def collect_today_totals(
    usd_to_cny: float,
    *,
    scanned_convs: list[tuple[str, Path, float, int, int]] | None = None,
    preloaded_path: Path | None = None,
    preloaded_entries: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Sum estimated cost and tokens across all conversations for the current local day."""
    now = time.time()
    local_now = dt.datetime.now().astimezone()
    day_key = local_now.strftime("%Y-%m-%d")
    p_sig, o_sig = PRICING_CATALOG.signatures()
    today_sig = (day_key, p_sig, o_sig, round(float(usd_to_cny), 6))

    cached = _TODAY_CACHE.get("data")
    if (
        cached is not None
        and _TODAY_CACHE.get("sig") == today_sig
        and (now - float(_TODAY_CACHE.get("ts") or 0.0)) < 5.0
    ):
        return cached

    day_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    if _TODAY_FILE_CACHE:
        stale_keys = [k for k, v in _TODAY_FILE_CACHE.items() if v[0] != day_key]
        for k in stale_keys:
            _TODAY_FILE_CACHE.pop(k, None)
    today_cost_usd = 0.0
    today_tokens = 0
    today_convs = 0

    convs = scanned_convs if scanned_convs is not None else _scan_brain_transcripts()
    for _, tx, mtime, mtime_ns, size in convs:
        if mtime < day_start:
            continue

        tx_key = str(tx)
        fc = _TODAY_FILE_CACHE.get(tx_key)
        if (
            fc is not None
            and fc[0] == day_key
            and fc[1] == mtime_ns
            and fc[2] == size
            and fc[3] == p_sig
            and fc[4] == o_sig
        ):
            today_cost_usd += fc[5]
            today_tokens += fc[6]
            if fc[7]:
                today_convs += 1
            continue

        if preloaded_path is not None and preloaded_entries is not None and tx == preloaded_path:
            tx_entries = preloaded_entries
        else:
            tx_entries = read_transcript(tx, cache=False)

        conv_cost_usd = 0.0
        conv_tokens = 0
        conv_had_today = False
        last_known_model = "unknown"
        for item in tx_entries:
            t = item.get("type")
            if t == "PLANNER_RESPONSE":
                if item.get("model"):
                    last_known_model = str(item.get("model"))
            elif t != "CHECKPOINT":
                continue
            ts = parse_iso_ts(item.get("created_at"))
            if ts is None or ts < day_start:
                continue
            p_in = int(item.get("input_tokens") or 0)
            p_cache = int(item.get("cache_read_tokens") or 0)
            p_out = int(item.get("output_tokens") or 0)
            if p_in == 0 and p_cache == 0 and p_out == 0:
                continue
            conv_had_today = True
            p_model = str(item.get("model") or last_known_model or "unknown")
            p_pricing = PRICING_CATALOG.resolve(p_model)
            step_usd, _ = calc_cost_usd(p_in, p_cache, p_out, p_pricing)
            conv_cost_usd += step_usd
            conv_tokens += p_in + p_cache + p_out

        _TODAY_FILE_CACHE[tx_key] = (
            day_key, mtime_ns, size, p_sig, o_sig,
            conv_cost_usd, conv_tokens, conv_had_today,
        )

        today_cost_usd += conv_cost_usd
        today_tokens += conv_tokens
        if conv_had_today:
            today_convs += 1

    result = {
        "todayCostCny": round(today_cost_usd * usd_to_cny, 4),
        "todayTokens": today_tokens,
        "todayConversations": today_convs,
    }
    _TODAY_CACHE["ts"] = now
    _TODAY_CACHE["sig"] = today_sig
    _TODAY_CACHE["data"] = result
    return result


def list_recent_conversations(limit: int | None = None) -> list[tuple[str, Path, float]]:
    found = [(cid, tx, mtime) for cid, tx, mtime, _, _ in _scan_brain_transcripts()]
    return found[:limit] if limit is not None else found


def read_conv_db_map() -> dict[str, dict[str, Any]]:
    if not CONV_DB_PATH.is_file():
        return {}
    result: dict[str, dict[str, Any]] = {}
    conn: sqlite3.Connection | None = None
    try:
        conn = sqlite3.connect(f"file:{CONV_DB_PATH}?mode=ro", uri=True, timeout=0.5)
        cur = conn.cursor()
        for cid, title, status, not_idle, last_user_time, last_user_idx, nesting_depth, parent_cid in cur.execute(
            "SELECT conversation_id, title, status, not_fully_idle, last_user_input_time, last_user_input_step_index, nesting_depth, parent_conversation_id FROM conversation_summaries"
        ):
            result[str(cid)] = {
                "title": str(title or "").strip(),
                "status": str(status or ""),
                "not_fully_idle": bool(not_idle),
                "last_user_input_time": str(last_user_time or ""),
                "last_user_input_step_index": int(last_user_idx) if last_user_idx is not None else -1,
                "nesting_depth": int(nesting_depth) if nesting_depth is not None else 0,
                "parent_conversation_id": str(parent_cid or "").strip(),
            }
    except Exception:
        return {}
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    return result


def collect_snapshot(
    conversation_id: str | None = None,
    *,
    full_steps: bool = False,
    steps_limit: int | None = None,
) -> dict[str, Any]:
    PRICING_CATALOG.maybe_trigger_background_sync()
    usd_to_cny, rate_source = PRICING_CATALOG.resolve_usd_to_cny()
    scanned = _scan_brain_transcripts()
    db_map = read_conv_db_map()
    now_ts = time.time()

    def _auto_follow_rank(item: tuple[str, Path, float, int, int]) -> tuple[int, float, int, float]:
        cid, _, mtime, _, _ = item
        meta = db_map.get(cid)
        if meta is None:
            return (1, mtime, 1, mtime)
        is_subagent = int(meta.get("nesting_depth") or 0) > 0 or bool(meta.get("parent_conversation_id"))
        user_ts = max(0.0, parse_iso_ts(meta.get("last_user_input_time")) or 0.0)
        is_active_running = (
            meta.get("status") == "CASCADE_RUN_STATUS_RUNNING"
            and (now_ts - mtime) < 600.0
        )
        return (0 if is_subagent else 1, user_ts, 1 if is_active_running else 0, mtime)

    scanned.sort(key=_auto_follow_rank, reverse=True)

    conv_list: list[dict[str, Any]] = []
    target_id = (conversation_id or "").strip()
    target_path: Path | None = None

    for cid, tx_path, mtime, mtime_ns, size in scanned:
        if not target_id:
            target_id = cid
        if cid == target_id:
            target_path = tx_path
        db_title = (db_map.get(cid) or {}).get("title") or ""
        title = db_title or cid[:8]
        if not db_title:
            cached_tx = get_cached_transcript(tx_path, mtime_ns, size)
            if cached_tx is not None:
                title = extract_title(cached_tx[:5], cid)
            else:
                try:
                    with tx_path.open("r", encoding="utf-8", errors="replace") as fp:
                        head = []
                        for _ in range(5):
                            ln = fp.readline()
                            if not ln:
                                break
                            try:
                                head.append(json.loads(ln))
                            except Exception:
                                pass
                        title = extract_title(head, cid)
                except Exception:
                    pass
        conv_list.append({
            "id": cid,
            "title": title,
            "updatedAt": int(mtime * 1000),
        })

    if target_id and target_path is None:
        candidate = BRAIN_DIR / target_id / ".system_generated" / "logs" / "transcript.jsonl"
        if candidate.is_file():
            target_path = candidate

    online_meta = PRICING_CATALOG.online_meta()

    if target_path is None:
        today_totals = collect_today_totals(usd_to_cny, scanned_convs=scanned)
        return {
            "empty": True,
            "conversations": conv_list,
            "refreshIntervalMs": get_refresh_interval_ms(),
            "visibleSections": get_visible_sections(),
            "pageSize": get_page_size(),
            "onlinePricingMeta": online_meta,
            **today_totals,
            "updatedAt": int(time.time() * 1000),
        }

    entries = read_transcript(target_path)
    today_totals = collect_today_totals(
        usd_to_cny,
        scanned_convs=scanned,
        preloaded_path=target_path,
        preloaded_entries=entries,
    )
    state_path = BRAIN_DIR / target_id / "scratch" / ".telemetry_state.json"
    state = load_json_safe(state_path, {})

    planner_steps: list[tuple[int, dict[str, Any]]] = []
    usage_steps: list[tuple[int, dict[str, Any]]] = []
    user_turn_indices: list[int] = []
    for idx, item in enumerate(entries):
        t = item.get("type")
        if t == "USER_INPUT" and item.get("source") == "USER_EXPLICIT":
            user_turn_indices.append(idx)
        elif t == "PLANNER_RESPONSE":
            planner_steps.append((idx, item))
            usage_steps.append((idx, item))
        elif t == "CHECKPOINT" and (
            int(item.get("input_tokens") or 0)
            + int(item.get("cache_read_tokens") or 0)
            + int(item.get("output_tokens") or 0)
            > 0
        ):
            usage_steps.append((idx, item))

    last_turn_entry_idx = user_turn_indices[-1] if user_turn_indices else -1

    total_in = 0
    total_cache = 0
    total_out = 0
    turn_in = 0
    turn_cache = 0
    turn_out = 0
    total_cost_usd = 0.0
    turn_cost_usd = 0.0
    recent_steps: list[dict[str, Any]] = []
    model_stats: dict[str, dict[str, Any]] = {}
    last_known_model = "unknown"

    for step_seq, (idx, p) in enumerate(usage_steps, start=1):
        p_in = int(p.get("input_tokens") or 0)
        p_cache = int(p.get("cache_read_tokens") or 0)
        p_out = int(p.get("output_tokens") or 0)
        if p.get("model"):
            last_known_model = str(p.get("model"))
        p_model = str(p.get("model") or last_known_model or "unknown")
        p_pricing = PRICING_CATALOG.resolve(p_model)
        c_usd, used_tier = calc_cost_usd(p_in, p_cache, p_out, p_pricing)

        total_in += p_in
        total_cache += p_cache
        total_out += p_out
        total_cost_usd += c_usd
        is_current_turn = idx > last_turn_entry_idx
        if is_current_turn:
            turn_in += p_in
            turn_cache += p_cache
            turn_out += p_out
            turn_cost_usd += c_usd

        ms = model_stats.setdefault(
            p_model,
            {"model": p_model, "steps": 0, "inTok": 0, "cacheTok": 0, "outTok": 0, "costUsd": 0.0},
        )
        ms["steps"] += 1
        ms["inTok"] += p_in
        ms["cacheTok"] += p_cache
        ms["outTok"] += p_out
        ms["costUsd"] += c_usd

        p_prompt = p_in + p_cache
        step_kind = "checkpoint" if p.get("type") == "CHECKPOINT" else "planner"
        recent_steps.append({
            "seq": step_seq,
            "kind": step_kind,
            "model": p_model,
            "inTok": p_in,
            "cacheTok": p_cache,
            "outTok": p_out,
            "cachePct": round((p_cache / p_prompt * 100.0), 1) if p_prompt > 0 else 0.0,
            "costCny": round(c_usd * usd_to_cny, 4),
            "tierActive": used_tier > 0,
            "tierThreshold": used_tier,
            "hasTools": bool(p.get("tool_calls")),
            "inCurrentTurn": is_current_turn,
            "createdAt": p.get("created_at") or "",
        })

    model_breakdown: list[dict[str, Any]] = []
    for ms in sorted(model_stats.values(), key=lambda x: (-x["costUsd"], -x["steps"])):
        m_prompt = ms["inTok"] + ms["cacheTok"]
        m_total = m_prompt + ms["outTok"]
        m_share = (ms["costUsd"] / total_cost_usd * 100.0) if total_cost_usd > 0 else 0.0
        model_breakdown.append({
            "model": ms["model"],
            "steps": ms["steps"],
            "inTok": ms["inTok"],
            "cacheTok": ms["cacheTok"],
            "outTok": ms["outTok"],
            "totalTok": m_total,
            "cachePct": round((ms["cacheTok"] / m_prompt * 100.0), 1) if m_prompt > 0 else 0.0,
            "costCny": round(ms["costUsd"] * usd_to_cny, 4),
            "costSharePct": round(m_share, 1),
        })

    turns = max(len(user_turn_indices), 1) if entries else 0
    steps = len(usage_steps)
    total_tok = total_in + total_cache + total_out
    turn_tok = turn_in + turn_cache + turn_out

    prompt_total = total_in + total_cache
    session_cache_pct = (total_cache / prompt_total * 100.0) if prompt_total > 0 else 0.0
    turn_prompt = turn_in + turn_cache
    turn_cache_pct = (turn_cache / turn_prompt * 100.0) if turn_prompt > 0 else 0.0

    latest_model = "unknown"
    ctx_used_tok = 0
    latest_prompt_tok = 0
    ctx_window = int(PRICING_CATALOG.resolve("").get("context_window") or 1_000_000)
    if planner_steps:
        last_p = planner_steps[-1][1]
        latest_model = str(last_p.get("model") or "unknown")
        latest_prompt_tok = int(last_p.get("input_tokens") or 0) + int(last_p.get("cache_read_tokens") or 0)
        ctx_used_tok = latest_prompt_tok + int(last_p.get("output_tokens") or 0)
        active_pricing, active_pricing_payload = PRICING_CATALOG.build_active_pricing_payload(
            latest_model, latest_prompt_tok
        )
        live_ctx_win = last_p.get("context_window") or last_p.get("max_context_tokens")
        ctx_window = int(live_ctx_win or active_pricing.get("context_window") or 1_000_000)
    else:
        active_pricing, active_pricing_payload = PRICING_CATALOG.build_active_pricing_payload("", 0)
    ctx_pct = min(ctx_used_tok / ctx_window * 100.0, 100.0) if ctx_window > 0 else 0.0

    db_meta = db_map.get(target_id) or {}
    timing = compute_turn_metrics(
        entries,
        last_turn_entry_idx,
        planner_steps,
        state,
        db_meta,
        target_path=target_path,
    )
    is_running = timing["is_running"]
    turn_latency_s = timing["turn_latency_s"]
    turn_model_s = timing["turn_model_s"]
    total_model_s = timing["total_model_s"]
    turn_tok_per_s = timing["turn_tok_per_s"]
    session_tok_per_s = timing["session_tok_per_s"]

    rev_steps = recent_steps[::-1]
    if full_steps:
        out_steps = rev_steps
        steps_truncated = False
    else:
        lim = max(1, int(steps_limit)) if (steps_limit is not None and steps_limit > 0) else DEFAULT_LITE_STEPS
        out_steps = rev_steps[:lim]
        steps_truncated = len(rev_steps) > lim

    return {
        "empty": False,
        "conversationId": target_id,
        "title": db_meta.get("title") or extract_title(entries, target_id),
        "model": latest_model,
        "turns": turns,
        "steps": steps,
        "isRunning": is_running,
        "turnLatencyS": round(turn_latency_s, 1),
        "turnModelS": round(turn_model_s, 1),
        "sessionModelS": round(total_model_s, 1),
        "turnTokPerS": round(turn_tok_per_s, 1),
        "sessionTokPerS": round(session_tok_per_s, 1),
        "totalTokens": total_tok,
        "turnTokens": turn_tok,
        "totalIn": total_in,
        "totalCache": total_cache,
        "totalOut": total_out,
        "turnIn": turn_in,
        "turnCache": turn_cache,
        "turnOut": turn_out,
        "turnCachePct": round(turn_cache_pct, 1),
        "sessionCachePct": round(session_cache_pct, 1),
        "ctxUsedTokens": ctx_used_tok,
        "ctxWindow": ctx_window,
        "ctxPct": round(ctx_pct, 1),
        "turnCostCny": round(turn_cost_usd * usd_to_cny, 4),
        "sessionCostCny": round(total_cost_usd * usd_to_cny, 4),
        "usdToCny": usd_to_cny,
        "rateSource": rate_source,
        "activePricing": active_pricing_payload,
        "onlinePricingMeta": online_meta,
        **today_totals,
        "refreshIntervalMs": get_refresh_interval_ms(),
        "visibleSections": get_visible_sections(),
        "pageSize": get_page_size(),
        "uiPreferences": get_ui_preferences(),
        "recentSteps": out_steps,
        "recentStepsTotal": len(rev_steps),
        "recentStepsTruncated": steps_truncated,
        "modelBreakdown": model_breakdown,
        "conversations": conv_list,
        "updatedAt": int(time.time() * 1000),
    }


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
                "capabilities": {
                    "tools": {},
                    "resources": {},
                },
                "serverInfo": {
                    "name": "telemetry-panel",
                    "version": "1.0.0",
                },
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
            saved = set_refresh_interval_ms(int(args.get("refreshIntervalMs") or DEFAULT_REFRESH_MS))
            send_msg({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": f"refreshIntervalMs={saved}"}],
                    "structuredContent": {"refreshIntervalMs": saved},
                },
            })
            return
        if name == "set_visible_sections":
            saved_prefs = set_ui_preferences(args)
            send_msg({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps({"visibleSections": saved_prefs["visibleSections"], "pageSize": saved_prefs["pageSize"]}, ensure_ascii=True)}],
                    "structuredContent": {"visibleSections": saved_prefs["visibleSections"], "pageSize": saved_prefs["pageSize"], "uiPreferences": saved_prefs},
                },
            })
            return
        if name == "set_ui_preferences":
            saved_prefs = set_ui_preferences(args)
            send_msg({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(saved_prefs, ensure_ascii=True)}],
                    "structuredContent": {"uiPreferences": saved_prefs},
                },
            })
            return
        if name == "save_model_pricing":
            res_obj = PRICING_CATALOG.save_override(args)
            send_msg({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(res_obj, ensure_ascii=True)}],
                    "structuredContent": res_obj,
                },
            })
            return
        if name == "sync_online_pricing":
            res_obj = PRICING_CATALOG.sync_online(str(args.get("modelKey") or ""))
            send_msg({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(res_obj, ensure_ascii=True)}],
                    "structuredContent": res_obj,
                },
            })
            return
        if name in ("open_telemetry", "get_telemetry_snapshot"):
            raw_limit = args.get("stepsLimit")
            parsed_limit = int(raw_limit) if isinstance(raw_limit, (int, float)) and raw_limit > 0 else None
            snap = collect_snapshot(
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
            send_msg({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": summary}],
                    "structuredContent": snap,
                },
            })
        else:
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
