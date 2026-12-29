"""Settings persistence and telemetry transcript/SQLite aggregation store."""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

from telemetry.pricing import PricingCatalog, calc_cost_usd, suggest_model_key, tiers_to_camel
from telemetry.timing import (
    JsonFileCache,
    compute_turn_metrics,
    get_cached_transcript,
    get_state_path,
    load_json_safe,
    parse_iso_ts,
    read_transcript,
)


MIN_REFRESH_MS = 500
MAX_REFRESH_MS = 60000
DEFAULT_REFRESH_MS = 3000
DEFAULT_LITE_STEPS = 20

ALL_MODULE_IDS = ("hero", "context", "session", "today", "records")
DEFAULT_VISIBLE_SECTIONS = {k: True for k in ALL_MODULE_IDS}
DEFAULT_UI_PREFS: dict[str, Any] = {
    "preset": "balanced",
    "moduleOrder": list(ALL_MODULE_IDS),
    "showPriceSub": False,
    "showTokenSplit": False,
    "recordCols": "compact",
    "cardStyle": "seamless",
    "includeSubagents": True,
    "lockSidePaneConv": False,
    "dailyBudgetCny": 0.0,
    "turnBudgetCny": 0.0,
}

_USER_REQUEST_RE = re.compile(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", re.S)
_WS_RE = re.compile(r"\s+")


def extract_title(entries: list[dict[str, Any]], conv_id: str) -> str:
    """Derive a compact conversation title from the first explicit user request entry."""
    for item in entries:
        if item.get("type") == "USER_INPUT" and item.get("source") == "USER_EXPLICIT":
            text = str(item.get("content") or "")
            m = _USER_REQUEST_RE.search(text)
            if m:
                text = m.group(1)
            text = _WS_RE.sub(" ", text).strip()
            if text:
                return text[:26] + ("..." if len(text) > 26 else "")
    return conv_id[:8]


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


def _clamp_page_size(raw: Any) -> int:
    try:
        ps = int(raw or 0)
    except Exception:
        ps = 0
    return 0 if ps <= 0 else max(4, min(50, ps))


def _clamp_budget(raw: Any) -> float:
    try:
        v = float(raw or 0.0)
    except Exception:
        return 0.0
    if v <= 0:
        return 0.0
    return round(min(100000.0, v), 2)


def _normalize_visible_sections(raw: Any, base: dict[str, bool] | None = None) -> dict[str, bool]:
    out = dict(base if base is not None else DEFAULT_VISIBLE_SECTIONS)
    if isinstance(raw, dict):
        for k in out:
            if k in raw:
                out[k] = bool(raw[k])
    return out


class SettingsStore:
    """Thread-safe reader/writer for `settings.json` UI preferences and refresh interval."""

    def __init__(self, settings_path: Path | str) -> None:
        self._cache = JsonFileCache(settings_path)

    def _build_prefs(self, cfg: dict[str, Any]) -> dict[str, Any]:
        raw = cfg.get("uiPreferences") if isinstance(cfg.get("uiPreferences"), dict) else None
        prefs: dict[str, Any] = {
            **DEFAULT_UI_PREFS,
            "moduleOrder": list(DEFAULT_UI_PREFS["moduleOrder"]),
            "visibleSections": _normalize_visible_sections(cfg.get("visibleSections")),
            "pageSize": _clamp_page_size(cfg.get("pageSize", 0)),
        }
        if raw is not None:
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
            if "includeSubagents" in raw:
                prefs["includeSubagents"] = bool(raw["includeSubagents"])
            if "lockSidePaneConv" in raw:
                prefs["lockSidePaneConv"] = bool(raw["lockSidePaneConv"])
            if "dailyBudgetCny" in raw:
                prefs["dailyBudgetCny"] = _clamp_budget(raw.get("dailyBudgetCny"))
            if "turnBudgetCny" in raw:
                prefs["turnBudgetCny"] = _clamp_budget(raw.get("turnBudgetCny"))
        return prefs

    def _extract_refresh_ms(self, cfg: dict[str, Any]) -> int:
        try:
            ms = int(cfg.get("refreshIntervalMs", DEFAULT_REFRESH_MS))
        except Exception:
            ms = DEFAULT_REFRESH_MS
        return max(MIN_REFRESH_MS, min(MAX_REFRESH_MS, ms))

    def refresh_interval_ms(self) -> int:
        cfg, _, _ = self._cache.load()
        return self._extract_refresh_ms(cfg)

    def set_refresh_interval_ms(self, ms: int) -> int:
        clamped = max(MIN_REFRESH_MS, min(MAX_REFRESH_MS, int(ms)))

        def _update(cfg: dict[str, Any]) -> int:
            cfg["refreshIntervalMs"] = clamped
            return clamped

        return int(self._cache.mutate(_update))

    def ui_preferences(self) -> dict[str, Any]:
        cfg, _, _ = self._cache.load()
        return self._build_prefs(cfg)

    def update_ui_preferences(self, args: dict[str, Any]) -> dict[str, Any]:
        def _update(cfg: dict[str, Any]) -> dict[str, Any]:
            cur = self._build_prefs(cfg)

            sections = args.get("visibleSections")
            if isinstance(sections, dict):
                vis = _normalize_visible_sections(sections, cur["visibleSections"])
                cur["visibleSections"] = vis
                cfg["visibleSections"] = vis

            if args.get("pageSize") is not None:
                try:
                    int(args.get("pageSize"))
                    clamped = _clamp_page_size(args.get("pageSize"))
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
            if "includeSubagents" in args:
                cur["includeSubagents"] = bool(args["includeSubagents"])
            if "lockSidePaneConv" in args:
                cur["lockSidePaneConv"] = bool(args["lockSidePaneConv"])
            if "dailyBudgetCny" in args:
                cur["dailyBudgetCny"] = _clamp_budget(args.get("dailyBudgetCny"))
            if "turnBudgetCny" in args:
                cur["turnBudgetCny"] = _clamp_budget(args.get("turnBudgetCny"))

            cfg["uiPreferences"] = {
                "preset": cur["preset"],
                "moduleOrder": cur["moduleOrder"],
                "showPriceSub": cur["showPriceSub"],
                "showTokenSplit": cur["showTokenSplit"],
                "recordCols": cur["recordCols"],
                "cardStyle": cur["cardStyle"],
                "includeSubagents": cur["includeSubagents"],
                "lockSidePaneConv": cur["lockSidePaneConv"],
                "dailyBudgetCny": cur["dailyBudgetCny"],
                "turnBudgetCny": cur["turnBudgetCny"],
            }
            return cur

        return self._cache.mutate(_update)

    def snapshot_fields(self) -> dict[str, Any]:
        cfg, _, _ = self._cache.load()
        return {
            "refreshIntervalMs": self._extract_refresh_ms(cfg),
            "uiPreferences": self._build_prefs(cfg),
        }


class TelemetryStore:
    """Scans conversation transcripts & SQLite summaries to assemble daily totals and live snapshots."""

    def __init__(
        self,
        app_data_dir: Path | str,
        pricing_catalog: PricingCatalog,
        settings_store: SettingsStore,
        *,
        active_conv_path: Path | str | None = None,
        default_lite_steps: int = DEFAULT_LITE_STEPS,
    ) -> None:
        base = Path(app_data_dir)
        self._brain_dir = base / "brain"
        self._conv_db_path = base / "conversation_summaries.db"
        self._active_conv_path = Path(active_conv_path) if active_conv_path is not None else None
        self._pricing = pricing_catalog
        self._settings = settings_store
        self._default_lite_steps = max(1, int(default_lite_steps))
        self._lock = threading.RLock()
        self._period_cache: dict[str, dict[str, Any]] = {}
        # tx_key -> (mtime_ns, size, p_sig, o_sig, {day_key: (cost_usd, tokens, steps)})
        self._file_daily_cache: dict[str, tuple[int, int, Any, Any, dict[str, tuple[float, int, int]]]] = {}
        # tx_key -> (mtime_ns, size, p_sig, o_sig, cost_usd, tokens, steps, in_tok, cache_tok, out_tok, model_stats, latest_model)
        self._sub_file_cache: dict[
            str,
            tuple[int, int, Any, Any, float, int, int, int, int, int, dict[str, dict[str, Any]], str],
        ] = {}
        # tx_key -> (mtime_ns, size, title)
        self._title_cache: dict[str, tuple[int, int, str]] = {}

    def scan_brain_transcripts(self) -> list[tuple[str, Path, float, int, int]]:
        if not self._brain_dir.is_dir():
            return []
        found: list[tuple[str, Path, float, int, int]] = []
        try:
            with os.scandir(self._brain_dir) as it:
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

    def read_conv_db_map(self) -> dict[str, dict[str, Any]]:
        """Read latest conversation summaries directly from SQLite (avoiding stale Windows NTFS WAL stat caching)."""
        if not self._conv_db_path.is_file():
            return {}
        result: dict[str, dict[str, Any]] = {}
        conn: sqlite3.Connection | None = None
        try:
            conn = sqlite3.connect(f"file:{self._conv_db_path}?mode=ro", uri=True, timeout=0.5)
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

    def _read_active_conv_hint(self) -> tuple[str, float]:
        if self._active_conv_path is None:
            return "", 0.0
        raw = load_json_safe(self._active_conv_path, {})
        if not isinstance(raw, dict):
            return "", 0.0
        cid = str(raw.get("conversationId") or "").strip()
        try:
            ts = max(float(raw.get("userTs") or 0.0), float(raw.get("updatedAt") or 0.0))
        except Exception:
            ts = 0.0
        return cid, ts

    @staticmethod
    def _latest_explicit_user_ts(entries: list[dict[str, Any]]) -> float:
        for item in reversed(entries):
            if item.get("type") == "USER_INPUT" and item.get("source") == "USER_EXPLICIT":
                ts = parse_iso_ts(item.get("created_at"))
                if ts and ts > 0:
                    return ts
        return 0.0

    @staticmethod
    def _is_subagent_meta(meta: dict[str, Any] | None) -> bool:
        if not meta:
            return False
        return int(meta.get("nesting_depth") or 0) > 0 or bool(meta.get("parent_conversation_id"))

    @staticmethod
    def _resolve_root_id(db_map: dict[str, dict[str, Any]], cid: str) -> str:
        cur = cid
        seen: set[str] = {cur}
        while True:
            parent = str((db_map.get(cur) or {}).get("parent_conversation_id") or "").strip()
            if not parent or parent in seen:
                return cur
            seen.add(parent)
            cur = parent

    @staticmethod
    def _find_descendants(db_map: dict[str, dict[str, Any]], root_id: str) -> list[str]:
        children: dict[str, list[str]] = {}
        for cid, meta in db_map.items():
            parent = str(meta.get("parent_conversation_id") or "").strip()
            if parent:
                children.setdefault(parent, []).append(cid)
        out: list[str] = []
        queue = list(children.get(root_id, []))
        seen: set[str] = {root_id}
        while queue:
            cur = queue.pop(0)
            if cur in seen:
                continue
            seen.add(cur)
            out.append(cur)
            queue.extend(children.get(cur, []))
        return out

    def _sum_all_entries(
        self,
        entries: list[dict[str, Any]],
        *,
        turn_start_ts: float | None = None,
    ) -> tuple[float, int, int, int, int, int, float, int, int, int, int, dict[str, dict[str, Any]], str]:
        """Return full and current-turn totals, token splits, model stats, and latest model for a transcript."""
        total_usd = 0.0
        total_tok = 0
        total_steps = 0
        total_in = 0
        total_cache = 0
        total_out = 0
        turn_usd = 0.0
        turn_tok = 0
        turn_in = 0
        turn_cache = 0
        turn_out = 0
        model_stats: dict[str, dict[str, Any]] = {}
        last_known_model = "unknown"
        resolved_models: dict[str, dict[str, Any]] = {}
        for item in entries:
            t = item.get("type")
            if t == "PLANNER_RESPONSE":
                if item.get("model"):
                    last_known_model = str(item.get("model"))
            elif t != "CHECKPOINT":
                continue
            p_in = int(item.get("input_tokens") or 0)
            p_cache = int(item.get("cache_read_tokens") or 0)
            p_out = int(item.get("output_tokens") or 0)
            if p_in == 0 and p_cache == 0 and p_out == 0:
                continue
            p_model = str(item.get("model") or last_known_model or "unknown")
            p_pricing = resolved_models.get(p_model)
            if p_pricing is None:
                p_pricing = self._pricing.resolve(p_model)
                resolved_models[p_model] = p_pricing
            step_usd, _ = calc_cost_usd(p_in, p_cache, p_out, p_pricing)
            tok = p_in + p_cache + p_out
            total_usd += step_usd
            total_tok += tok
            total_steps += 1
            total_in += p_in
            total_cache += p_cache
            total_out += p_out

            ms = model_stats.setdefault(
                p_model,
                {"model": p_model, "steps": 0, "inTok": 0, "cacheTok": 0, "outTok": 0, "costUsd": 0.0},
            )
            ms["steps"] += 1
            ms["inTok"] += p_in
            ms["cacheTok"] += p_cache
            ms["outTok"] += p_out
            ms["costUsd"] += step_usd

            if turn_start_ts is not None and turn_start_ts > 0:
                ts = parse_iso_ts(item.get("created_at"))
                if ts is not None and ts >= turn_start_ts:
                    turn_usd += step_usd
                    turn_tok += tok
                    turn_in += p_in
                    turn_cache += p_cache
                    turn_out += p_out
        return (
            total_usd, total_tok, total_steps, total_in, total_cache, total_out,
            turn_usd, turn_tok, turn_in, turn_cache, turn_out,
            model_stats, last_known_model,
        )

    @staticmethod
    def _merge_model_stats(
        target: dict[str, dict[str, Any]],
        incoming: dict[str, dict[str, Any]],
    ) -> None:
        for mk, mv in incoming.items():
            dst = target.get(mk)
            if dst is None:
                target[mk] = dict(mv)
            else:
                dst["steps"] += mv["steps"]
                dst["inTok"] += mv["inTok"]
                dst["cacheTok"] += mv["cacheTok"]
                dst["outTok"] += mv["outTok"]
                dst["costUsd"] += mv["costUsd"]

    def _collect_subagent_rollup(
        self,
        root_id: str,
        db_map: dict[str, dict[str, Any]],
        scanned_by_id: dict[str, tuple[str, Path, float, int, int]],
        p_sig: Any,
        o_sig: Any,
        turn_start_ts: float | None,
        *,
        title_map: dict[str, str] | None = None,
        now_ts: float | None = None,
    ) -> dict[str, Any]:
        descendants = self._find_descendants(db_map, root_id)
        if not descendants:
            return {
                "count": 0,
                "steps": 0,
                "tokens": 0,
                "in_tok": 0,
                "cache_tok": 0,
                "out_tok": 0,
                "cost_usd": 0.0,
                "turn_count": 0,
                "turn_tokens": 0,
                "turn_in_tok": 0,
                "turn_cache_tok": 0,
                "turn_out_tok": 0,
                "turn_cost_usd": 0.0,
                "model_stats": {},
                "items": [],
            }
        sub_count = 0
        sub_steps = 0
        sub_tokens = 0
        sub_in = 0
        sub_cache = 0
        sub_out = 0
        sub_cost_usd = 0.0
        turn_sub_count = 0
        turn_sub_tokens = 0
        turn_sub_in = 0
        turn_sub_cache = 0
        turn_sub_out = 0
        turn_sub_cost_usd = 0.0
        merged_models: dict[str, dict[str, Any]] = {}
        items: list[dict[str, Any]] = []
        ts_ref = time.time() if now_ts is None else now_ts
        titles = title_map or {}

        for sub_id in descendants:
            rec = scanned_by_id.get(sub_id)
            if rec is None:
                continue
            _, tx, mtime, mtime_ns, size = rec
            tx_key = str(tx)
            might_be_in_turn = bool(turn_start_ts and turn_start_ts > 0 and mtime >= turn_start_ts - 1.0)
            with self._lock:
                cached = self._sub_file_cache.get(tx_key)
            if (
                not might_be_in_turn
                and cached is not None
                and cached[0] == mtime_ns
                and cached[1] == size
                and cached[2] == p_sig
                and cached[3] == o_sig
            ):
                c_usd, c_tok, c_steps, c_in, c_cache, c_out, m_stats, latest_model = (
                    cached[4], cached[5], cached[6], cached[7], cached[8], cached[9], cached[10], cached[11],
                )
                t_usd, t_tok, t_in, t_cache, t_out = 0.0, 0, 0, 0, 0
            else:
                entries = read_transcript(tx, cache=might_be_in_turn)
                (
                    c_usd, c_tok, c_steps, c_in, c_cache, c_out,
                    t_usd, t_tok, t_in, t_cache, t_out,
                    m_stats, latest_model,
                ) = self._sum_all_entries(
                    entries,
                    turn_start_ts=turn_start_ts if might_be_in_turn else None,
                )
                with self._lock:
                    self._sub_file_cache[tx_key] = (
                        mtime_ns, size, p_sig, o_sig,
                        c_usd, c_tok, c_steps, c_in, c_cache, c_out,
                        {k: dict(v) for k, v in m_stats.items()},
                        latest_model,
                    )
            if c_steps > 0:
                sub_count += 1
                sub_steps += c_steps
                sub_tokens += c_tok
                sub_in += c_in
                sub_cache += c_cache
                sub_out += c_out
                sub_cost_usd += c_usd
                self._merge_model_stats(merged_models, m_stats)
                sub_meta = db_map.get(sub_id) or {}
                sub_running = (
                    sub_meta.get("status") == "CASCADE_RUN_STATUS_RUNNING"
                    and (ts_ref - mtime) < 600.0
                )
                sub_title = sub_meta.get("title") or titles.get(sub_id) or sub_id[:8]
                items.append({
                    "id": sub_id,
                    "title": sub_title,
                    "model": latest_model,
                    "steps": c_steps,
                    "tokens": c_tok,
                    "costUsd": c_usd,
                    "inCurrentTurn": t_tok > 0,
                    "isRunning": sub_running,
                })
            if t_tok > 0:
                turn_sub_count += 1
                turn_sub_tokens += t_tok
                turn_sub_in += t_in
                turn_sub_cache += t_cache
                turn_sub_out += t_out
                turn_sub_cost_usd += t_usd

        items.sort(key=lambda x: (-x["costUsd"], -x["tokens"]))
        return {
            "count": sub_count,
            "steps": sub_steps,
            "tokens": sub_tokens,
            "in_tok": sub_in,
            "cache_tok": sub_cache,
            "out_tok": sub_out,
            "cost_usd": sub_cost_usd,
            "turn_count": turn_sub_count,
            "turn_tokens": turn_sub_tokens,
            "turn_in_tok": turn_sub_in,
            "turn_cache_tok": turn_sub_cache,
            "turn_out_tok": turn_sub_out,
            "turn_cost_usd": turn_sub_cost_usd,
            "model_stats": merged_models,
            "items": items,
        }

    def _sum_daily_buckets(self, entries: list[dict[str, Any]]) -> dict[str, tuple[float, int, int]]:
        """Aggregate `(cost_usd, tokens, steps)` bucketed by local YYYY-MM-DD date."""
        buckets: dict[str, list[Any]] = {}
        last_known_model = "unknown"
        resolved_models: dict[str, dict[str, Any]] = {}
        for item in entries:
            t = item.get("type")
            if t == "PLANNER_RESPONSE":
                if item.get("model"):
                    last_known_model = str(item.get("model"))
            elif t != "CHECKPOINT":
                continue
            ts = parse_iso_ts(item.get("created_at"))
            if ts is None:
                continue
            p_in = int(item.get("input_tokens") or 0)
            p_cache = int(item.get("cache_read_tokens") or 0)
            p_out = int(item.get("output_tokens") or 0)
            if p_in == 0 and p_cache == 0 and p_out == 0:
                continue
            d_key = dt.datetime.fromtimestamp(ts).astimezone().strftime("%Y-%m-%d")
            p_model = str(item.get("model") or last_known_model or "unknown")
            p_pricing = resolved_models.get(p_model)
            if p_pricing is None:
                p_pricing = self._pricing.resolve(p_model)
                resolved_models[p_model] = p_pricing
            step_usd, _ = calc_cost_usd(p_in, p_cache, p_out, p_pricing)
            b = buckets.get(d_key)
            if b is None:
                buckets[d_key] = [step_usd, p_in + p_cache + p_out, 1]
            else:
                b[0] += step_usd
                b[1] += p_in + p_cache + p_out
                b[2] += 1
        return {k: (float(v[0]), int(v[1]), int(v[2])) for k, v in buckets.items()}

    def collect_period_totals(
        self,
        usd_to_cny: float,
        *,
        stats_range: str = "today",
        scanned_convs: list[tuple[str, Path, float, int, int]] | None = None,
        db_map: dict[str, dict[str, Any]] | None = None,
        title_map: dict[str, str] | None = None,
        active_file_sig: tuple[int, int] | None = None,
    ) -> dict[str, Any]:
        """Aggregate estimated cost, tokens, root-session ranking, and daily trend for `today | 7d | month`."""
        norm_range = stats_range if stats_range in ("today", "7d", "month") else "today"
        label_map = {"today": "今日", "7d": "近7日", "month": "本月"}
        now = time.time()
        local_now = dt.datetime.now().astimezone()
        today_dt = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
        day_key = today_dt.strftime("%Y-%m-%d")

        if norm_range == "7d":
            start_dt = today_dt - dt.timedelta(days=6)
        elif norm_range == "month":
            start_dt = today_dt.replace(day=1)
        else:
            start_dt = today_dt
        start_key = start_dt.strftime("%Y-%m-%d")
        range_start_ts = start_dt.timestamp()

        p_sig, o_sig = self._pricing.signatures()
        convs = scanned_convs if scanned_convs is not None else self.scan_brain_transcripts()
        resolved_db = db_map if db_map is not None else self.read_conv_db_map()
        titles = title_map or {}
        range_files_sig = tuple(
            (cid, mtime_ns, size, (resolved_db.get(cid) or {}).get("title") or "")
            for cid, _, mtime, mtime_ns, size in convs
            if mtime >= range_start_ts
        )
        cache_sig = (norm_range, day_key, p_sig, o_sig, round(float(usd_to_cny), 6), range_files_sig)

        with self._lock:
            entry = self._period_cache.get(norm_range)
            if entry is not None and entry.get("sig") == cache_sig:
                return entry["data"]

        total_cost_usd = 0.0
        total_tokens = 0
        root_groups: dict[str, dict[str, Any]] = {}
        trend_buckets: dict[str, list[Any]] = {}

        for cid, tx, mtime, mtime_ns, size in convs:
            if mtime < range_start_ts:
                continue

            tx_key = str(tx)
            with self._lock:
                fc = self._file_daily_cache.get(tx_key)
            if (
                fc is not None
                and fc[0] == mtime_ns
                and fc[1] == size
                and fc[2] == p_sig
                and fc[3] == o_sig
            ):
                buckets = fc[4]
            else:
                buckets = self._sum_daily_buckets(read_transcript(tx, cache=False))
                with self._lock:
                    self._file_daily_cache[tx_key] = (mtime_ns, size, p_sig, o_sig, buckets)

            conv_cost_usd = 0.0
            conv_tokens = 0
            conv_steps = 0
            for d_k, (b_usd, b_tok, b_steps) in buckets.items():
                if d_k < start_key or d_k > day_key:
                    continue
                conv_cost_usd += b_usd
                conv_tokens += b_tok
                conv_steps += b_steps
                if norm_range != "today":
                    tb = trend_buckets.get(d_k)
                    if tb is None:
                        trend_buckets[d_k] = [b_usd, b_tok, b_steps]
                    else:
                        tb[0] += b_usd
                        tb[1] += b_tok
                        tb[2] += b_steps

            if conv_steps <= 0:
                continue

            total_cost_usd += conv_cost_usd
            total_tokens += conv_tokens

            root_id = self._resolve_root_id(resolved_db, cid)
            grp = root_groups.get(root_id)
            if grp is None:
                root_title = (
                    titles.get(root_id)
                    or (resolved_db.get(root_id) or {}).get("title")
                    or titles.get(cid)
                    or root_id[:8]
                )
                grp = {
                    "id": root_id,
                    "title": root_title,
                    "costUsd": 0.0,
                    "tokens": 0,
                    "steps": 0,
                    "subagentCount": 0,
                }
                root_groups[root_id] = grp
            grp["costUsd"] += conv_cost_usd
            grp["tokens"] += conv_tokens
            grp["steps"] += conv_steps
            if cid != root_id:
                grp["subagentCount"] += 1

        breakdown: list[dict[str, Any]] = []
        for grp in sorted(root_groups.values(), key=lambda x: (-x["costUsd"], -x["tokens"]))[:30]:
            share = (grp["costUsd"] / total_cost_usd * 100.0) if total_cost_usd > 0 else 0.0
            breakdown.append({
                "id": grp["id"],
                "title": grp["title"],
                "costCny": round(grp["costUsd"] * usd_to_cny, 4),
                "tokens": grp["tokens"],
                "steps": grp["steps"],
                "subagentCount": grp["subagentCount"],
                "costSharePct": round(share, 1),
            })

        daily_trend: list[dict[str, Any]] = []
        if norm_range != "today":
            cur_dt = start_dt
            while cur_dt <= today_dt:
                dk = cur_dt.strftime("%Y-%m-%d")
                tb = trend_buckets.get(dk)
                daily_trend.append({
                    "date": cur_dt.strftime("%m-%d"),
                    "isoDate": dk,
                    "costCny": round(float(tb[0]) * usd_to_cny, 4) if tb else 0.0,
                    "tokens": int(tb[1]) if tb else 0,
                    "steps": int(tb[2]) if tb else 0,
                })
                cur_dt += dt.timedelta(days=1)

        result = {
            "range": norm_range,
            "label": label_map[norm_range],
            "costCny": round(total_cost_usd * usd_to_cny, 4),
            "tokens": total_tokens,
            "conversations": len(root_groups),
            "breakdown": breakdown,
            "dailyTrend": daily_trend,
        }
        with self._lock:
            self._period_cache[norm_range] = {"ts": now, "sig": cache_sig, "data": result}
        return result

    def collect_today_totals(
        self,
        usd_to_cny: float,
        *,
        scanned_convs: list[tuple[str, Path, float, int, int]] | None = None,
        db_map: dict[str, dict[str, Any]] | None = None,
        title_map: dict[str, str] | None = None,
        active_file_sig: tuple[int, int] | None = None,
    ) -> dict[str, Any]:
        """Sum estimated cost, tokens, and per-session ranking across all conversations for the current local day."""
        p = self.collect_period_totals(
            usd_to_cny,
            stats_range="today",
            scanned_convs=scanned_convs,
            db_map=db_map,
            title_map=title_map,
            active_file_sig=active_file_sig,
        )
        return {
            "todayCostCny": p["costCny"],
            "todayTokens": p["tokens"],
            "todayConversations": p["conversations"],
            "todayBreakdown": p["breakdown"],
        }

    def collect_snapshot(
        self,
        conversation_id: str | None = None,
        *,
        full_steps: bool = False,
        stats_range: str = "today",
    ) -> dict[str, Any]:
        """Assemble the full or truncated telemetry snapshot for the requested or active conversation."""
        norm_range = stats_range if stats_range in ("today", "7d", "month") else "today"
        self._pricing.maybe_trigger_background_sync()
        usd_to_cny, rate_source = self._pricing.resolve_usd_to_cny()
        scanned = self.scan_brain_transcripts()
        db_map = self.read_conv_db_map()
        active_hint_cid, active_hint_ts = self._read_active_conv_hint()
        now_ts = time.time()

        # Check actual USER_EXPLICIT timestamps for the top recently-modified transcripts whose mtime
        # outpaces SQLite `last_user_input_time`, so newly sent messages win immediately even if DB lags.
        tx_user_ts_map: dict[str, float] = {}
        checked_fresh = 0
        for cid, tx_path, mtime, _, _ in scanned:
            if checked_fresh >= 6:
                break
            meta = db_map.get(cid)
            if self._is_subagent_meta(meta):
                continue
            db_u_ts = max(0.0, parse_iso_ts((meta or {}).get("last_user_input_time")) or 0.0)
            if mtime > db_u_ts + 0.5:
                checked_fresh += 1
                tx_entries = read_transcript(tx_path, cache=True)
                u_ts = self._latest_explicit_user_ts(tx_entries)
                if u_ts > 0:
                    tx_user_ts_map[cid] = u_ts

        def _auto_follow_rank(item: tuple[str, Path, float, int, int]) -> tuple[int, float, int, float]:
            cid, _, mtime, _, _ = item
            meta = db_map.get(cid)
            if meta is None:
                eff_ts = max(tx_user_ts_map.get(cid, 0.0), active_hint_ts if cid == active_hint_cid else 0.0, mtime)
                return (1, eff_ts, 1, mtime)
            is_subagent = self._is_subagent_meta(meta)
            db_user_ts = max(0.0, parse_iso_ts(meta.get("last_user_input_time")) or 0.0)
            eff_user_ts = max(
                db_user_ts,
                tx_user_ts_map.get(cid, 0.0),
                active_hint_ts if (not is_subagent and cid == active_hint_cid) else 0.0,
            )
            is_active_running = (
                meta.get("status") == "CASCADE_RUN_STATUS_RUNNING"
                and (now_ts - mtime) < 600.0
            )
            return (0 if is_subagent else 1, eff_user_ts, 1 if is_active_running else 0, mtime)

        scanned.sort(key=_auto_follow_rank, reverse=True)

        conv_list: list[dict[str, Any]] = []
        conv_list_ids: set[str] = set()
        title_map: dict[str, str] = {}
        scanned_by_id: dict[str, tuple[str, Path, float, int, int]] = {}
        target_id = (conversation_id or "").strip()
        target_path: Path | None = None
        target_file_sig: tuple[int, int] | None = None
        max_conv_list = 50

        for rec in scanned:
            cid, tx_path, mtime, mtime_ns, size = rec
            scanned_by_id[cid] = rec
            if not target_id:
                target_id = cid
            if cid == target_id:
                target_path = tx_path
                target_file_sig = (mtime_ns, size)
            meta = db_map.get(cid)
            is_subagent = self._is_subagent_meta(meta)
            is_running_conv = bool(
                meta
                and meta.get("status") == "CASCADE_RUN_STATUS_RUNNING"
                and (now_ts - mtime) < 600.0
            )
            db_title = (meta or {}).get("title") or ""
            title = db_title or cid[:8]
            if not db_title and (not is_subagent or cid == target_id):
                tx_key = str(tx_path)
                cached_tx = get_cached_transcript(tx_path, mtime_ns, size)
                if cached_tx is not None:
                    title = extract_title(cached_tx[:5], cid)
                    with self._lock:
                        self._title_cache[tx_key] = (mtime_ns, size, title)
                else:
                    with self._lock:
                        t_cached = self._title_cache.get(tx_key)
                    if t_cached is not None and t_cached[0] == mtime_ns and t_cached[1] == size:
                        title = t_cached[2]
                    else:
                        try:
                            with tx_path.open("r", encoding="utf-8", errors="replace") as fp:
                                head = []
                                for _ in range(20):
                                    ln = fp.readline()
                                    if not ln:
                                        break
                                    try:
                                        parsed = json.loads(ln)
                                        head.append(parsed)
                                        if (
                                            parsed.get("type") == "USER_INPUT"
                                            and parsed.get("source") == "USER_EXPLICIT"
                                        ):
                                            break
                                    except Exception:
                                        pass
                                title = extract_title(head, cid)
                        except Exception:
                            pass
                        with self._lock:
                            self._title_cache[tx_key] = (mtime_ns, size, title)
            title_map[cid] = title
            if (not is_subagent and len(conv_list) < max_conv_list) or cid == target_id:
                if cid not in conv_list_ids:
                    conv_list_ids.add(cid)
                    conv_list.append({
                        "id": cid,
                        "title": title,
                        "updatedAt": int(mtime * 1000),
                        "isRunning": is_running_conv,
                    })

        if target_id and target_path is None:
            candidate = self._brain_dir / target_id / ".system_generated" / "logs" / "transcript.jsonl"
            if candidate.is_file():
                target_path = candidate
                try:
                    st = candidate.stat()
                    target_file_sig = (int(st.st_mtime_ns), int(st.st_size))
                except Exception:
                    pass

        online_meta = self._pricing.online_meta()
        local_overrides = self._pricing.list_user_overrides()
        settings_fields = self._settings.snapshot_fields()

        if target_path is None:
            today_period = self.collect_period_totals(
                usd_to_cny,
                stats_range="today",
                scanned_convs=scanned,
                db_map=db_map,
                title_map=title_map,
            )
            period_stats = (
                today_period
                if norm_range == "today"
                else self.collect_period_totals(
                    usd_to_cny,
                    stats_range=norm_range,
                    scanned_convs=scanned,
                    db_map=db_map,
                    title_map=title_map,
                )
            )
            return {
                "empty": True,
                "conversations": conv_list,
                **settings_fields,
                "onlinePricingMeta": online_meta,
                "localOverrides": local_overrides,
                "todayCostCny": today_period["costCny"],
                "todayTokens": today_period["tokens"],
                "todayConversations": today_period["conversations"],
                "todayBreakdown": today_period["breakdown"],
                "periodStats": period_stats,
                "subagents": [],
                "parentConversationId": "",
                "parentTitle": "",
                "hookStatus": {
                    "active": active_hint_ts > 0,
                    "lastSeenAt": int(active_hint_ts * 1000) if active_hint_ts > 0 else 0,
                    "hasCurrentConvState": False,
                },
                "updatedAt": int(time.time() * 1000),
            }

        entries = read_transcript(target_path)
        p_sig, o_sig = self._pricing.signatures()
        state_path = get_state_path(str(self._brain_dir / target_id), target_id)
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
        target_daily_buckets: dict[str, list[Any]] = {}
        recent_steps: list[dict[str, Any]] = []
        model_stats: dict[str, dict[str, Any]] = {}
        resolved_models: dict[str, dict[str, Any]] = {}
        last_known_model = "unknown"

        for step_seq, (idx, p) in enumerate(usage_steps, start=1):
            p_in = int(p.get("input_tokens") or 0)
            p_cache = int(p.get("cache_read_tokens") or 0)
            p_out = int(p.get("output_tokens") or 0)
            if p.get("model"):
                last_known_model = str(p.get("model"))
            p_model = str(p.get("model") or last_known_model or "unknown")
            p_pricing = resolved_models.get(p_model)
            if p_pricing is None:
                p_pricing = self._pricing.resolve(p_model)
                resolved_models[p_model] = p_pricing
            c_usd, used_tier = calc_cost_usd(p_in, p_cache, p_out, p_pricing)

            total_in += p_in
            total_cache += p_cache
            total_out += p_out
            total_cost_usd += c_usd
            step_ts = parse_iso_ts(p.get("created_at"))
            if step_ts is not None and (p_in > 0 or p_cache > 0 or p_out > 0):
                d_k = dt.datetime.fromtimestamp(step_ts).astimezone().strftime("%Y-%m-%d")
                tb = target_daily_buckets.get(d_k)
                if tb is None:
                    target_daily_buckets[d_k] = [c_usd, p_in + p_cache + p_out, 1]
                else:
                    tb[0] += c_usd
                    tb[1] += p_in + p_cache + p_out
                    tb[2] += 1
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

        if target_file_sig is not None:
            with self._lock:
                self._file_daily_cache[str(target_path)] = (
                    target_file_sig[0],
                    target_file_sig[1],
                    p_sig,
                    o_sig,
                    {k: (float(v[0]), int(v[1]), int(v[2])) for k, v in target_daily_buckets.items()},
                )
        today_period = self.collect_period_totals(
            usd_to_cny,
            stats_range="today",
            scanned_convs=scanned,
            db_map=db_map,
            title_map=title_map,
            active_file_sig=target_file_sig,
        )
        period_stats = (
            today_period
            if norm_range == "today"
            else self.collect_period_totals(
                usd_to_cny,
                stats_range=norm_range,
                scanned_convs=scanned,
                db_map=db_map,
                title_map=title_map,
                active_file_sig=target_file_sig,
            )
        )
        today_totals = {
            "todayCostCny": today_period["costCny"],
            "todayTokens": today_period["tokens"],
            "todayConversations": today_period["conversations"],
            "todayBreakdown": today_period["breakdown"],
        }

        last_turn_ts = (
            parse_iso_ts(entries[last_turn_entry_idx].get("created_at"))
            if last_turn_entry_idx >= 0
            else None
        )
        sub_rollup = self._collect_subagent_rollup(
            target_id,
            db_map,
            scanned_by_id,
            p_sig,
            o_sig,
            last_turn_ts,
            title_map=title_map,
            now_ts=now_ts,
        )
        include_subagents = bool(settings_fields["uiPreferences"].get("includeSubagents", True))

        eff_model_stats: dict[str, dict[str, Any]] = {k: dict(v) for k, v in model_stats.items()}
        if include_subagents and sub_rollup["model_stats"]:
            self._merge_model_stats(eff_model_stats, sub_rollup["model_stats"])

        turns = max(len(user_turn_indices), 1) if entries else 0
        steps = len(usage_steps)
        eff_total_in = total_in + (sub_rollup["in_tok"] if include_subagents else 0)
        eff_total_cache = total_cache + (sub_rollup["cache_tok"] if include_subagents else 0)
        eff_total_out = total_out + (sub_rollup["out_tok"] if include_subagents else 0)
        eff_turn_in = turn_in + (sub_rollup["turn_in_tok"] if include_subagents else 0)
        eff_turn_cache = turn_cache + (sub_rollup["turn_cache_tok"] if include_subagents else 0)
        eff_turn_out = turn_out + (sub_rollup["turn_out_tok"] if include_subagents else 0)

        total_tok = eff_total_in + eff_total_cache + eff_total_out
        turn_tok = eff_turn_in + eff_turn_cache + eff_turn_out
        eff_session_usd = total_cost_usd + (sub_rollup["cost_usd"] if include_subagents else 0.0)
        eff_turn_usd = turn_cost_usd + (sub_rollup["turn_cost_usd"] if include_subagents else 0.0)

        model_breakdown: list[dict[str, Any]] = []
        for ms in sorted(eff_model_stats.values(), key=lambda x: (-x["costUsd"], -x["steps"])):
            m_prompt = ms["inTok"] + ms["cacheTok"]
            m_total = m_prompt + ms["outTok"]
            m_share = (ms["costUsd"] / eff_session_usd * 100.0) if eff_session_usd > 0 else 0.0
            mp = resolved_models.get(ms["model"])
            if mp is None:
                mp = self._pricing.resolve(ms["model"])
                resolved_models[ms["model"]] = mp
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
                "pricing": {
                    "inputPerM": mp["input_per_m"],
                    "cacheReadPerM": mp["cache_read_per_m"],
                    "outputPerM": mp["output_per_m"],
                    "contextWindow": mp["context_window"],
                    "tiers": tiers_to_camel(mp.get("tiers") or []),
                    "providerName": mp.get("provider_name") or "",
                    "providerOfficial": bool(mp.get("provider_official")),
                    "source": mp["source"],
                    "matchedKey": mp["matchedKey"],
                    "suggestedKey": suggest_model_key(ms["model"]),
                },
            })

        subagents_out: list[dict[str, Any]] = [
            {
                "id": it["id"],
                "title": it["title"],
                "model": it["model"],
                "steps": it["steps"],
                "tokens": it["tokens"],
                "costCny": round(it["costUsd"] * usd_to_cny, 4),
                "inCurrentTurn": it["inCurrentTurn"],
                "isRunning": it["isRunning"],
            }
            for it in sub_rollup["items"]
        ]

        prompt_total = eff_total_in + eff_total_cache
        session_cache_pct = (eff_total_cache / prompt_total * 100.0) if prompt_total > 0 else 0.0
        turn_prompt = eff_turn_in + eff_turn_cache
        turn_cache_pct = (eff_turn_cache / turn_prompt * 100.0) if turn_prompt > 0 else 0.0

        latest_model = "unknown"
        ctx_used_tok = 0
        latest_prompt_tok = 0
        ctx_compacted = False
        ctx_window = int(self._pricing.resolve("").get("context_window") or 1_000_000)
        last_usage_entry = usage_steps[-1][1] if usage_steps else None
        if planner_steps:
            last_p = planner_steps[-1][1]
            latest_model = str(last_p.get("model") or "unknown")
        elif last_known_model and last_known_model != "unknown":
            latest_model = last_known_model

        if last_usage_entry is not None and last_usage_entry.get("type") == "CHECKPOINT":
            ctx_compacted = True
            ctx_used_tok = int(last_usage_entry.get("output_tokens") or 0)
            latest_prompt_tok = ctx_used_tok
            active_pricing, active_pricing_payload = self._pricing.build_active_pricing_payload(
                latest_model, latest_prompt_tok
            )
            live_ctx_win = (
                (planner_steps[-1][1].get("context_window") or planner_steps[-1][1].get("max_context_tokens"))
                if planner_steps
                else None
            )
            ctx_window = int(live_ctx_win or active_pricing.get("context_window") or 1_000_000)
        elif planner_steps:
            last_p = planner_steps[-1][1]
            latest_prompt_tok = int(last_p.get("input_tokens") or 0) + int(last_p.get("cache_read_tokens") or 0)
            ctx_used_tok = latest_prompt_tok + int(last_p.get("output_tokens") or 0)
            active_pricing, active_pricing_payload = self._pricing.build_active_pricing_payload(
                latest_model, latest_prompt_tok
            )
            live_ctx_win = last_p.get("context_window") or last_p.get("max_context_tokens")
            ctx_window = int(live_ctx_win or active_pricing.get("context_window") or 1_000_000)
        else:
            active_pricing, active_pricing_payload = self._pricing.build_active_pricing_payload("", 0)
        ctx_pct = min(ctx_used_tok / ctx_window * 100.0, 100.0) if ctx_window > 0 else 0.0

        db_meta = db_map.get(target_id) or {}
        parent_cid = str(db_meta.get("parent_conversation_id") or "").strip()
        parent_title = ""
        if parent_cid:
            parent_title = (
                (db_map.get(parent_cid) or {}).get("title")
                or title_map.get(parent_cid)
                or parent_cid[:8]
            )

        state_hook_ts = float(state.get("last_hook_ts") or 0.0)
        last_hook_ts = max(state_hook_ts, active_hint_ts)
        hook_status = {
            "active": last_hook_ts > 0,
            "lastSeenAt": int(last_hook_ts * 1000) if last_hook_ts > 0 else 0,
            "hasCurrentConvState": state_hook_ts > 0,
        }

        timing = compute_turn_metrics(
            entries,
            last_turn_entry_idx,
            planner_steps,
            state,
            db_meta,
            target_path=target_path,
        )

        rev_steps = recent_steps[::-1]
        if full_steps:
            out_steps = rev_steps
            steps_truncated = False
        else:
            lim = self._default_lite_steps
            out_steps = rev_steps[:lim]
            steps_truncated = len(rev_steps) > lim

        return {
            "empty": False,
            "conversationId": target_id,
            "title": db_meta.get("title") or extract_title(entries, target_id),
            "model": latest_model,
            "turns": turns,
            "steps": steps,
            "isRunning": timing["is_running"],
            "turnLatencyS": round(timing["turn_latency_s"], 1),
            "turnModelS": round(timing["turn_model_s"], 1),
            "sessionModelS": round(timing["total_model_s"], 1),
            "turnTokPerS": round(timing["turn_tok_per_s"], 1),
            "sessionTokPerS": round(timing["session_tok_per_s"], 1),
            "totalTokens": total_tok,
            "turnTokens": turn_tok,
            "totalIn": eff_total_in,
            "totalCache": eff_total_cache,
            "totalOut": eff_total_out,
            "turnIn": eff_turn_in,
            "turnCache": eff_turn_cache,
            "turnOut": eff_turn_out,
            "turnCachePct": round(turn_cache_pct, 1),
            "sessionCachePct": round(session_cache_pct, 1),
            "ctxUsedTokens": ctx_used_tok,
            "ctxWindow": ctx_window,
            "ctxPct": round(ctx_pct, 1),
            "ctxCompacted": ctx_compacted,
            "turnCostCny": round(eff_turn_usd * usd_to_cny, 4),
            "sessionCostCny": round(eff_session_usd * usd_to_cny, 4),
            "mainTurnCostCny": round(turn_cost_usd * usd_to_cny, 4),
            "mainSessionCostCny": round(total_cost_usd * usd_to_cny, 4),
            "subagentCount": sub_rollup["count"],
            "subagentSteps": sub_rollup["steps"],
            "subagentTokens": sub_rollup["tokens"],
            "subagentCostCny": round(sub_rollup["cost_usd"] * usd_to_cny, 4),
            "turnSubagentCount": sub_rollup["turn_count"],
            "turnSubagentTokens": sub_rollup["turn_tokens"],
            "turnSubagentCostCny": round(sub_rollup["turn_cost_usd"] * usd_to_cny, 4),
            "subagents": subagents_out,
            "parentConversationId": parent_cid,
            "parentTitle": parent_title,
            "usdToCny": usd_to_cny,
            "rateSource": rate_source,
            "activePricing": active_pricing_payload,
            "onlinePricingMeta": online_meta,
            "localOverrides": local_overrides,
            **today_totals,
            "periodStats": period_stats,
            "hookStatus": hook_status,
            **settings_fields,
            "recentSteps": out_steps,
            "recentStepsTotal": len(rev_steps),
            "recentStepsTruncated": steps_truncated,
            "modelBreakdown": model_breakdown,
            "conversations": conv_list,
            "updatedAt": int(time.time() * 1000),
        }
