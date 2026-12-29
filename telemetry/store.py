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

from telemetry.pricing import PricingCatalog, calc_cost_usd
from telemetry.timing import (
    JsonFileCache,
    compute_turn_metrics,
    file_sig,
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
        default_lite_steps: int = DEFAULT_LITE_STEPS,
    ) -> None:
        base = Path(app_data_dir)
        self._brain_dir = base / "brain"
        self._conv_db_path = base / "conversation_summaries.db"
        self._pricing = pricing_catalog
        self._settings = settings_store
        self._default_lite_steps = max(1, int(default_lite_steps))
        self._lock = threading.RLock()
        self._today_cache: dict[str, Any] = {"ts": 0.0, "sig": None, "data": None}
        # tx_key -> (day_key, mtime_ns, size, p_sig, o_sig, cost_usd, tokens, steps, had_today)
        self._today_file_cache: dict[str, tuple[str, int, int, Any, Any, float, int, int, bool]] = {}
        # tx_key -> (mtime_ns, size, p_sig, o_sig, cost_usd, tokens, steps)
        self._sub_file_cache: dict[str, tuple[int, int, Any, Any, float, int, int]] = {}
        self._db_cache_sig: tuple[Any, Any] | None = None
        self._db_cache_map: dict[str, dict[str, Any]] = {}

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
        if not self._conv_db_path.is_file():
            with self._lock:
                self._db_cache_sig = None
                self._db_cache_map = {}
            return {}
        wal_path = Path(f"{self._conv_db_path}-wal")
        db_sig = (file_sig(self._conv_db_path), file_sig(wal_path))
        with self._lock:
            if self._db_cache_sig == db_sig:
                return self._db_cache_map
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
        with self._lock:
            self._db_cache_sig = db_sig
            self._db_cache_map = result
        return result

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
    ) -> tuple[float, int, int, float, int]:
        """Return `(total_usd, total_tokens, total_steps, turn_usd, turn_tokens)` for a transcript."""
        total_usd = 0.0
        total_tok = 0
        total_steps = 0
        turn_usd = 0.0
        turn_tok = 0
        last_known_model = "unknown"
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
            p_pricing = self._pricing.resolve(p_model)
            step_usd, _ = calc_cost_usd(p_in, p_cache, p_out, p_pricing)
            tok = p_in + p_cache + p_out
            total_usd += step_usd
            total_tok += tok
            total_steps += 1
            if turn_start_ts is not None and turn_start_ts > 0:
                ts = parse_iso_ts(item.get("created_at"))
                if ts is not None and ts >= turn_start_ts:
                    turn_usd += step_usd
                    turn_tok += tok
        return total_usd, total_tok, total_steps, turn_usd, turn_tok

    def _collect_subagent_rollup(
        self,
        root_id: str,
        db_map: dict[str, dict[str, Any]],
        scanned_by_id: dict[str, tuple[str, Path, float, int, int]],
        p_sig: Any,
        o_sig: Any,
        turn_start_ts: float | None,
    ) -> dict[str, Any]:
        descendants = self._find_descendants(db_map, root_id)
        if not descendants:
            return {
                "count": 0,
                "steps": 0,
                "tokens": 0,
                "cost_usd": 0.0,
                "turn_count": 0,
                "turn_tokens": 0,
                "turn_cost_usd": 0.0,
            }
        sub_count = 0
        sub_steps = 0
        sub_tokens = 0
        sub_cost_usd = 0.0
        turn_sub_count = 0
        turn_sub_tokens = 0
        turn_sub_cost_usd = 0.0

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
                c_usd, c_tok, c_steps = cached[4], cached[5], cached[6]
                t_usd, t_tok = 0.0, 0
            else:
                entries = read_transcript(tx, cache=might_be_in_turn)
                c_usd, c_tok, c_steps, t_usd, t_tok = self._sum_all_entries(
                    entries,
                    turn_start_ts=turn_start_ts if might_be_in_turn else None,
                )
                with self._lock:
                    self._sub_file_cache[tx_key] = (mtime_ns, size, p_sig, o_sig, c_usd, c_tok, c_steps)
            if c_steps > 0:
                sub_count += 1
                sub_steps += c_steps
                sub_tokens += c_tok
                sub_cost_usd += c_usd
            if t_tok > 0:
                turn_sub_count += 1
                turn_sub_tokens += t_tok
                turn_sub_cost_usd += t_usd

        return {
            "count": sub_count,
            "steps": sub_steps,
            "tokens": sub_tokens,
            "cost_usd": sub_cost_usd,
            "turn_count": turn_sub_count,
            "turn_tokens": turn_sub_tokens,
            "turn_cost_usd": turn_sub_cost_usd,
        }

    def _sum_day_entries(self, entries: list[dict[str, Any]], day_start: float) -> tuple[float, int, int, bool]:
        conv_cost_usd = 0.0
        conv_tokens = 0
        conv_steps = 0
        conv_had_today = False
        last_known_model = "unknown"
        for item in entries:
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
            conv_steps += 1
            p_model = str(item.get("model") or last_known_model or "unknown")
            p_pricing = self._pricing.resolve(p_model)
            step_usd, _ = calc_cost_usd(p_in, p_cache, p_out, p_pricing)
            conv_cost_usd += step_usd
            conv_tokens += p_in + p_cache + p_out
        return conv_cost_usd, conv_tokens, conv_steps, conv_had_today

    def collect_today_totals(
        self,
        usd_to_cny: float,
        *,
        scanned_convs: list[tuple[str, Path, float, int, int]] | None = None,
        db_map: dict[str, dict[str, Any]] | None = None,
        title_map: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """Sum estimated cost, tokens, and per-session ranking across all conversations for the current local day."""
        now = time.time()
        local_now = dt.datetime.now().astimezone()
        day_key = local_now.strftime("%Y-%m-%d")
        p_sig, o_sig = self._pricing.signatures()
        today_sig = (day_key, p_sig, o_sig, round(float(usd_to_cny), 6))

        with self._lock:
            cached = self._today_cache.get("data")
            if (
                cached is not None
                and self._today_cache.get("sig") == today_sig
                and (now - float(self._today_cache.get("ts") or 0.0)) < 5.0
            ):
                return cached
            if self._today_file_cache:
                stale_keys = [k for k, v in self._today_file_cache.items() if v[0] != day_key]
                for k in stale_keys:
                    self._today_file_cache.pop(k, None)

        day_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
        today_cost_usd = 0.0
        today_tokens = 0
        root_groups: dict[str, dict[str, Any]] = {}

        convs = scanned_convs if scanned_convs is not None else self.scan_brain_transcripts()
        resolved_db = db_map if db_map is not None else self.read_conv_db_map()
        titles = title_map or {}

        for cid, tx, mtime, mtime_ns, size in convs:
            if mtime < day_start:
                continue

            tx_key = str(tx)
            with self._lock:
                fc = self._today_file_cache.get(tx_key)
            if (
                fc is not None
                and fc[0] == day_key
                and fc[1] == mtime_ns
                and fc[2] == size
                and fc[3] == p_sig
                and fc[4] == o_sig
            ):
                conv_cost_usd, conv_tokens, conv_steps, conv_had_today = fc[5], fc[6], fc[7], fc[8]
            else:
                conv_cost_usd, conv_tokens, conv_steps, conv_had_today = self._sum_day_entries(
                    read_transcript(tx, cache=False), day_start
                )
                with self._lock:
                    self._today_file_cache[tx_key] = (
                        day_key, mtime_ns, size, p_sig, o_sig,
                        conv_cost_usd, conv_tokens, conv_steps, conv_had_today,
                    )

            if not conv_had_today:
                continue

            today_cost_usd += conv_cost_usd
            today_tokens += conv_tokens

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

        today_breakdown: list[dict[str, Any]] = []
        for grp in sorted(root_groups.values(), key=lambda x: (-x["costUsd"], -x["tokens"]))[:30]:
            share = (grp["costUsd"] / today_cost_usd * 100.0) if today_cost_usd > 0 else 0.0
            today_breakdown.append({
                "id": grp["id"],
                "title": grp["title"],
                "costCny": round(grp["costUsd"] * usd_to_cny, 4),
                "tokens": grp["tokens"],
                "steps": grp["steps"],
                "subagentCount": grp["subagentCount"],
                "costSharePct": round(share, 1),
            })

        result = {
            "todayCostCny": round(today_cost_usd * usd_to_cny, 4),
            "todayTokens": today_tokens,
            "todayConversations": len(root_groups),
            "todayBreakdown": today_breakdown,
        }
        with self._lock:
            self._today_cache["ts"] = now
            self._today_cache["sig"] = today_sig
            self._today_cache["data"] = result
        return result

    def collect_snapshot(
        self,
        conversation_id: str | None = None,
        *,
        full_steps: bool = False,
    ) -> dict[str, Any]:
        """Assemble the full or truncated telemetry snapshot for the requested or active conversation."""
        self._pricing.maybe_trigger_background_sync()
        usd_to_cny, rate_source = self._pricing.resolve_usd_to_cny()
        scanned = self.scan_brain_transcripts()
        db_map = self.read_conv_db_map()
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
        title_map: dict[str, str] = {}
        scanned_by_id: dict[str, tuple[str, Path, float, int, int]] = {}
        target_id = (conversation_id or "").strip()
        target_path: Path | None = None
        target_file_sig: tuple[int, int] | None = None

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
            db_title = (meta or {}).get("title") or ""
            title = db_title or cid[:8]
            if not db_title and (not is_subagent or cid == target_id):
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
            title_map[cid] = title
            if not is_subagent or cid == target_id:
                conv_list.append({
                    "id": cid,
                    "title": title,
                    "updatedAt": int(mtime * 1000),
                })

        if target_id and target_path is None:
            candidate = self._brain_dir / target_id / ".system_generated" / "logs" / "transcript.jsonl"
            if candidate.is_file():
                target_path = candidate

        online_meta = self._pricing.online_meta()
        local_overrides = self._pricing.list_user_overrides()
        settings_fields = self._settings.snapshot_fields()

        if target_path is None:
            today_totals = self.collect_today_totals(
                usd_to_cny, scanned_convs=scanned, db_map=db_map, title_map=title_map
            )
            return {
                "empty": True,
                "conversations": conv_list,
                **settings_fields,
                "onlinePricingMeta": online_meta,
                "localOverrides": local_overrides,
                **today_totals,
                "updatedAt": int(time.time() * 1000),
            }

        entries = read_transcript(target_path)
        local_now = dt.datetime.now().astimezone()
        day_key = local_now.strftime("%Y-%m-%d")
        day_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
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
        target_today_cost_usd = 0.0
        target_today_tokens = 0
        target_today_steps = 0
        target_had_today = False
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
            p_pricing = self._pricing.resolve(p_model)
            c_usd, used_tier = calc_cost_usd(p_in, p_cache, p_out, p_pricing)

            total_in += p_in
            total_cache += p_cache
            total_out += p_out
            total_cost_usd += c_usd
            step_ts = parse_iso_ts(p.get("created_at"))
            if step_ts is not None and step_ts >= day_start and (p_in > 0 or p_cache > 0 or p_out > 0):
                target_had_today = True
                target_today_cost_usd += c_usd
                target_today_tokens += p_in + p_cache + p_out
                target_today_steps += 1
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
                self._today_file_cache[str(target_path)] = (
                    day_key, target_file_sig[0], target_file_sig[1], p_sig, o_sig,
                    target_today_cost_usd, target_today_tokens, target_today_steps, target_had_today,
                )
        today_totals = self.collect_today_totals(
            usd_to_cny, scanned_convs=scanned, db_map=db_map, title_map=title_map
        )

        last_turn_ts = (
            parse_iso_ts(entries[last_turn_entry_idx].get("created_at"))
            if last_turn_entry_idx >= 0
            else None
        )
        sub_rollup = self._collect_subagent_rollup(
            target_id, db_map, scanned_by_id, p_sig, o_sig, last_turn_ts
        )
        include_subagents = bool(settings_fields["uiPreferences"].get("includeSubagents", True))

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
        main_total_tok = total_in + total_cache + total_out
        main_turn_tok = turn_in + turn_cache + turn_out
        total_tok = main_total_tok + (sub_rollup["tokens"] if include_subagents else 0)
        turn_tok = main_turn_tok + (sub_rollup["turn_tokens"] if include_subagents else 0)
        eff_session_usd = total_cost_usd + (sub_rollup["cost_usd"] if include_subagents else 0.0)
        eff_turn_usd = turn_cost_usd + (sub_rollup["turn_cost_usd"] if include_subagents else 0.0)

        prompt_total = total_in + total_cache
        session_cache_pct = (total_cache / prompt_total * 100.0) if prompt_total > 0 else 0.0
        turn_prompt = turn_in + turn_cache
        turn_cache_pct = (turn_cache / turn_prompt * 100.0) if turn_prompt > 0 else 0.0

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
            "usdToCny": usd_to_cny,
            "rateSource": rate_source,
            "activePricing": active_pricing_payload,
            "onlinePricingMeta": online_meta,
            "localOverrides": local_overrides,
            **today_totals,
            **settings_fields,
            "recentSteps": out_steps,
            "recentStepsTotal": len(rev_steps),
            "recentStepsTruncated": steps_truncated,
            "modelBreakdown": model_breakdown,
            "conversations": conv_list,
            "updatedAt": int(time.time() * 1000),
        }
