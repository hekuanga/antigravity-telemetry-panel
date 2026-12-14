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
    compute_turn_metrics,
    file_sig,
    get_cached_transcript,
    load_json_safe,
    parse_iso_ts,
    read_transcript,
    save_json_safe,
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
        self._path = Path(settings_path)
        self._lock = threading.RLock()
        self._rev = 0
        self._sig: tuple[int, int, int] | None = None
        self._data: dict[str, Any] = {}

    def _load_raw(self) -> dict[str, Any]:
        with self._lock:
            sig = file_sig(self._path, self._rev)
            if sig[0] == 0:
                self._sig = sig
                self._data = {}
                return {}
            if self._sig == sig:
                return self._data
            data = load_json_safe(self._path, {})
            if not isinstance(data, dict):
                data = {}
            self._sig = sig
            self._data = data
            return data

    def _save_raw(self, cfg: dict[str, Any]) -> None:
        save_json_safe(self._path, cfg)
        with self._lock:
            self._rev += 1
            self._sig = None
            self._data = dict(cfg)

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
        return prefs

    def _extract_refresh_ms(self, cfg: dict[str, Any]) -> int:
        try:
            ms = int(cfg.get("refreshIntervalMs", DEFAULT_REFRESH_MS))
        except Exception:
            ms = DEFAULT_REFRESH_MS
        return max(MIN_REFRESH_MS, min(MAX_REFRESH_MS, ms))

    def refresh_interval_ms(self) -> int:
        return self._extract_refresh_ms(self._load_raw())

    def set_refresh_interval_ms(self, ms: int) -> int:
        clamped = max(MIN_REFRESH_MS, min(MAX_REFRESH_MS, int(ms)))
        with self._lock:
            cfg = load_json_safe(self._path, {})
            if not isinstance(cfg, dict):
                cfg = {}
            cfg["refreshIntervalMs"] = clamped
            self._save_raw(cfg)
        return clamped

    def ui_preferences(self) -> dict[str, Any]:
        return self._build_prefs(self._load_raw())

    def update_ui_preferences(self, args: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            cfg = load_json_safe(self._path, {})
            if not isinstance(cfg, dict):
                cfg = {}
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

            cfg["uiPreferences"] = {
                "preset": cur["preset"],
                "moduleOrder": cur["moduleOrder"],
                "showPriceSub": cur["showPriceSub"],
                "showTokenSplit": cur["showTokenSplit"],
                "recordCols": cur["recordCols"],
                "cardStyle": cur["cardStyle"],
            }
            self._save_raw(cfg)
            return cur

    def snapshot_fields(self) -> dict[str, Any]:
        cfg = self._load_raw()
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
        self._today_file_cache: dict[str, tuple[str, int, int, Any, Any, float, int, bool]] = {}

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

    def collect_today_totals(
        self,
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
        today_convs = 0

        convs = scanned_convs if scanned_convs is not None else self.scan_brain_transcripts()
        for _, tx, mtime, mtime_ns, size in convs:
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
                p_pricing = self._pricing.resolve(p_model)
                step_usd, _ = calc_cost_usd(p_in, p_cache, p_out, p_pricing)
                conv_cost_usd += step_usd
                conv_tokens += p_in + p_cache + p_out

            with self._lock:
                self._today_file_cache[tx_key] = (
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
        steps_limit: int | None = None,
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
            candidate = self._brain_dir / target_id / ".system_generated" / "logs" / "transcript.jsonl"
            if candidate.is_file():
                target_path = candidate

        online_meta = self._pricing.online_meta()
        settings_fields = self._settings.snapshot_fields()

        if target_path is None:
            today_totals = self.collect_today_totals(usd_to_cny, scanned_convs=scanned)
            return {
                "empty": True,
                "conversations": conv_list,
                **settings_fields,
                "onlinePricingMeta": online_meta,
                **today_totals,
                "updatedAt": int(time.time() * 1000),
            }

        entries = read_transcript(target_path)
        today_totals = self.collect_today_totals(
            usd_to_cny,
            scanned_convs=scanned,
            preloaded_path=target_path,
            preloaded_entries=entries,
        )
        state_path = self._brain_dir / target_id / "scratch" / ".telemetry_state.json"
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
            p_pricing = self._pricing.resolve(p_model)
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
        ctx_window = int(self._pricing.resolve("").get("context_window") or 1_000_000)
        if planner_steps:
            last_p = planner_steps[-1][1]
            latest_model = str(last_p.get("model") or "unknown")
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
            lim = max(1, int(steps_limit)) if (steps_limit is not None and steps_limit > 0) else self._default_lite_steps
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
            "turnCostCny": round(turn_cost_usd * usd_to_cny, 4),
            "sessionCostCny": round(total_cost_usd * usd_to_cny, 4),
            "usdToCny": usd_to_cny,
            "rateSource": rate_source,
            "activePricing": active_pricing_payload,
            "onlinePricingMeta": online_meta,
            **today_totals,
            **settings_fields,
            "recentSteps": out_steps,
            "recentStepsTotal": len(rev_steps),
            "recentStepsTruncated": steps_truncated,
            "modelBreakdown": model_breakdown,
            "conversations": conv_list,
            "updatedAt": int(time.time() * 1000),
        }
