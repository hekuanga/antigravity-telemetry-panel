#!/usr/bin/env python3
"""Zero-dependency MCP stdio server for the Antigravity Telemetry Panel MCP App."""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sqlite3
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


PLUGIN_ROOT = Path(__file__).resolve().parent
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

OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
LITELLM_PRICES_URL = (
    "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"
)
FX_PRIMARY_URL = "https://open.er-api.com/v6/latest/USD"
FX_FALLBACK_URL = "https://api.frankfurter.app/latest?from=USD&to=CNY"
AUTO_SYNC_INTERVAL_S = 24 * 3600
AUTO_SYNC_DELAY_S = 12.0
DEFAULT_LITE_STEPS = 20

_TODAY_CACHE: dict[str, Any] = {"ts": 0.0, "sig": None, "data": None}
_TODAY_FILE_CACHE: dict[str, tuple[str, int, int, Any, Any, float, int, bool]] = {}
_TRANSCRIPT_CACHE: dict[str, tuple[int, int, list[dict[str, Any]]]] = {}
_MAX_TRANSCRIPT_CACHE = 8

_ONLINE_CACHE: dict[str, Any] = {"sig": None, "rev": 0, "data": {}, "index": None}
_PRICING_CACHE: dict[str, Any] = {"sig": None, "rev": 0, "data": {}, "index": None}
_SETTINGS_CACHE: dict[str, Any] = {"sig": None, "rev": 0, "data": {}}
_RESOLVED_PRICING_CACHE: dict[tuple[Any, Any, str], dict[str, Any]] = {}
_RESOLVED_CACHE_SIG: tuple[Any, Any] | None = None

_AUTO_SYNC_LOCK = threading.Lock()
_SYNC_EXEC_LOCK = threading.Lock()
_CACHE_LOCK = threading.RLock()
_AUTO_SYNC_STARTED = False


def load_json_safe(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def save_json_safe(path: Path, data: Any) -> None:
    tmp_path: Path | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(data, ensure_ascii=False, indent=2)
        tmp_path = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        tmp_path.write_text(payload, encoding="utf-8")
        os.replace(tmp_path, path)
    except Exception:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass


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


def _file_sig(path: Path, rev: int = 0) -> tuple[int, int, int]:
    try:
        st = path.stat()
        return (int(st.st_mtime_ns), int(st.st_size), rev)
    except Exception:
        return (0, 0, rev)


def load_settings_cached() -> dict[str, Any]:
    sig = _file_sig(SETTINGS_PATH, int(_SETTINGS_CACHE.get("rev") or 0))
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


_ISO_SUBSEC_RE = re.compile(r"(\.\d{6})\d+")


def parse_iso_ts(value: str | None) -> float | None:
    if not value:
        return None
    try:
        s = value.strip()
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        s = _ISO_SUBSEC_RE.sub(r"\1", s)
        return dt.datetime.fromisoformat(s).timestamp()
    except Exception:
        return None


def _load_pricing_bundle() -> tuple[dict[str, Any], tuple[int, int, int], tuple[dict[str, Any], dict[str, Any]]]:
    with _CACHE_LOCK:
        rev = int(_PRICING_CACHE.get("rev") or 0)
        sig = _file_sig(PRICING_PATH, rev)
        if _PRICING_CACHE.get("sig") == sig and _PRICING_CACHE.get("index") is not None:
            return _PRICING_CACHE["data"], sig, _PRICING_CACHE["index"]
        data = load_json_safe(PRICING_PATH, {}) if sig[0] > 0 else {}
        if not isinstance(data, dict):
            data = {}
        models = data.get("models") if isinstance(data.get("models"), dict) else {}
        index = _build_model_index(models)
        _PRICING_CACHE["sig"] = sig
        _PRICING_CACHE["data"] = data
        _PRICING_CACHE["index"] = index
        return data, sig, index


def _load_online_bundle() -> tuple[dict[str, Any], tuple[int, int, int], tuple[dict[str, Any], dict[str, Any]]]:
    with _CACHE_LOCK:
        rev = int(_ONLINE_CACHE.get("rev") or 0)
        sig = _file_sig(ONLINE_PRICING_PATH, rev)
        if sig[0] == 0:
            empty_idx: tuple[dict[str, Any], dict[str, Any]] = ({}, {})
            if _ONLINE_CACHE.get("sig") != sig:
                _ONLINE_CACHE["sig"] = sig
                _ONLINE_CACHE["data"] = {}
                _ONLINE_CACHE["index"] = empty_idx
            return {}, sig, empty_idx
        if _ONLINE_CACHE.get("sig") == sig and _ONLINE_CACHE.get("index") is not None:
            return _ONLINE_CACHE["data"], sig, _ONLINE_CACHE["index"]
        data = load_json_safe(ONLINE_PRICING_PATH, {})
        if not isinstance(data, dict):
            data = {}
        models = data.get("models") if isinstance(data.get("models"), dict) else {}
        index = _build_model_index(models)
        _ONLINE_CACHE["sig"] = sig
        _ONLINE_CACHE["data"] = data
        _ONLINE_CACHE["index"] = index
        return data, sig, index


def load_online_pricing() -> dict[str, Any]:
    data, _, _ = _load_online_bundle()
    return data


_REGION_PREFIX_RE = re.compile(
    r"^(?:us|eu|apac|au|global|jp|kr|uk|ca)[./]",
    re.IGNORECASE,
)
_NON_STANDARD_SUFFIX_RE = re.compile(
    r"(?::(?:free|beta|extended|thinking|nitro|floor|exacto|batch|online)|(?:_|-)flex|(?:_|-)priority|(?:_|-)batches|(?:_|-)ultrafast)$",
    re.IGNORECASE,
)
_ABOVE_K_INPUT_RE = re.compile(r"^input_cost_per_token_above_(\d+)k_tokens$")
_VERSION_DOT_RE = re.compile(r"(?<=\d)\.(?=\d)")
_EFFORT_SUFFIX_RE = re.compile(r"-(low|medium|high|max|minimal|thinking)$")


def _normalize_model_key(name: str) -> str:
    s = (name or "").strip().lower()
    if "/" in s:
        s = s.rsplit("/", 1)[-1]
    if ":" in s:
        s = s.split(":", 1)[0]
    return s


def _canonical_version_key(name: str) -> str:
    """Unify dot/dash version separators (e.g. claude-sonnet-4.5 == claude-sonnet-4-5)."""
    return _VERSION_DOT_RE.sub("-", _normalize_model_key(name))


def _strip_effort_suffix(name: str) -> str:
    return _EFFORT_SUFFIX_RE.sub("", name)


def _build_model_index(table: dict[str, Any]) -> tuple[dict[str, tuple[str, dict[str, Any]]], dict[str, tuple[str, dict[str, Any]]]]:
    lower_map: dict[str, tuple[str, dict[str, Any]]] = {}
    canon_map: dict[str, tuple[str, dict[str, Any]]] = {}
    for k, v in table.items():
        if isinstance(v, dict):
            lower_map[k.lower()] = (k, v)
            canon_map[_canonical_version_key(k)] = (k, v)
    return lower_map, canon_map


def _match_from_index(
    model_name: str,
    lower_map: dict[str, tuple[str, dict[str, Any]]],
    canon_map: dict[str, tuple[str, dict[str, Any]]],
) -> tuple[str, dict[str, Any]] | None:
    if not lower_map or not model_name:
        return None
    norm = _normalize_model_key(model_name)
    canon = _canonical_version_key(model_name)
    stripped = _strip_effort_suffix(norm)
    stripped_canon = _strip_effort_suffix(canon)

    for cand in (norm, stripped):
        if cand in lower_map:
            return lower_map[cand]
    for cand in (canon, stripped_canon):
        if cand in canon_map:
            return canon_map[cand]

    best_key = ""
    best_pair = None
    for k_lower, pair in lower_map.items():
        if (norm.startswith(k_lower) or stripped.startswith(k_lower)) and len(k_lower) > len(best_key):
            best_key = k_lower
            best_pair = pair
    if best_pair is not None:
        return best_pair
    for k_canon, pair in canon_map.items():
        if (canon.startswith(k_canon) or stripped_canon.startswith(k_canon)) and len(k_canon) > len(best_key):
            best_key = k_canon
            best_pair = pair
    return best_pair


def _match_from_map(model_name: str, table: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    if not table or not model_name:
        return None
    lower_map, canon_map = _build_model_index(table)
    return _match_from_index(model_name, lower_map, canon_map)


def _extract_tiers(val: dict[str, Any]) -> list[dict[str, Any]]:
    """Extract sorted dynamic pricing tiers from new `tiers` list or legacy `above_200k` dict."""
    tiers_out: list[dict[str, Any]] = []
    seen_thresholds: set[int] = set()

    raw_tiers = val.get("tiers")
    if isinstance(raw_tiers, list):
        for t in raw_tiers:
            if not isinstance(t, dict):
                continue
            try:
                th = int(t.get("threshold") or t.get("min_prompt_tokens") or 0)
                if th <= 0 or th in seen_thresholds:
                    continue
                seen_thresholds.add(th)
                in_val = t.get("input_per_m", t.get("inputPerM", val.get("input_per_m", 1.25)))
                c_val = t.get("cache_read_per_m", t.get("cacheReadPerM", val.get("cache_read_per_m", 0.0)))
                out_val = t.get("output_per_m", t.get("outputPerM", val.get("output_per_m", 10.0)))
                tiers_out.append({
                    "threshold": th,
                    "input_per_m": round(max(0.0, float(in_val)), 4),
                    "cache_read_per_m": round(max(0.0, float(c_val)), 4),
                    "output_per_m": round(max(0.0, float(out_val)), 4),
                })
            except Exception:
                continue

    legacy = val.get("above_200k")
    if isinstance(legacy, dict):
        try:
            th = int(legacy.get("threshold", 200000))
            if th > 0 and th not in seen_thresholds:
                seen_thresholds.add(th)
                tiers_out.append({
                    "threshold": th,
                    "input_per_m": round(max(0.0, float(legacy.get("input_per_m", val.get("input_per_m", 1.25)))), 4),
                    "cache_read_per_m": round(max(0.0, float(legacy.get("cache_read_per_m", val.get("cache_read_per_m", 0.0)))), 4),
                    "output_per_m": round(max(0.0, float(legacy.get("output_per_m", val.get("output_per_m", 10.0)))), 4),
                })
        except Exception:
            pass

    tiers_out.sort(key=lambda x: x["threshold"])
    return tiers_out


def resolve_model_pricing(
    model_name: str,
    pricing_cfg: dict[str, Any],
    online_cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Resolve model pricing with priority: local pricing.json -> online cache -> default."""
    global _RESOLVED_CACHE_SIG
    with _CACHE_LOCK:
        use_cached = (
            pricing_cfg is _PRICING_CACHE.get("data")
            and (online_cfg is None or online_cfg is _ONLINE_CACHE.get("data"))
        )
        if use_cached:
            p_sig = _PRICING_CACHE.get("sig")
            o_sig = _ONLINE_CACHE.get("sig") if online_cfg is not None else None
            pair_sig = (p_sig, o_sig)
            if _RESOLVED_CACHE_SIG != pair_sig:
                _RESOLVED_PRICING_CACHE.clear()
                _RESOLVED_CACHE_SIG = pair_sig
            cache_key = (p_sig, o_sig, model_name)
            cached = _RESOLVED_PRICING_CACHE.get(cache_key)
            if cached is not None:
                return cached
            local_idx = _PRICING_CACHE.get("index") or ({}, {})
            online_idx = (_ONLINE_CACHE.get("index") or ({}, {})) if online_cfg is not None else ({}, {})
        else:
            local_idx = None
            online_idx = None
            p_sig = None
            o_sig = None

    if local_idx is not None:
        hit = _match_from_index(model_name, local_idx[0], local_idx[1])
    else:
        hit = _match_from_map(model_name, pricing_cfg.get("models") or {})

    if hit:
        k, val = hit
        pname, pofficial = _normalize_saved_provider(val.get("provider_name"), val.get("provider_official"))
        res = {
            "input_per_m": float(val.get("input_per_m", 1.25)),
            "cache_read_per_m": float(val.get("cache_read_per_m", 0.125)),
            "output_per_m": float(val.get("output_per_m", 10.0)),
            "context_window": int(val.get("context_window", 1000000)),
            "tiers": _extract_tiers(val),
            "provider_name": pname,
            "provider_official": pofficial,
            "source": "local",
            "matchedKey": k,
        }
        if use_cached:
            with _CACHE_LOCK:
                if _RESOLVED_CACHE_SIG == (p_sig, o_sig):
                    _RESOLVED_PRICING_CACHE[(p_sig, o_sig, model_name)] = res
        return res

    if online_idx is not None:
        hit = _match_from_index(model_name, online_idx[0], online_idx[1])
    else:
        hit = _match_from_map(model_name, (online_cfg or {}).get("models") or {})

    if hit:
        k, val = hit
        pname, pofficial = _normalize_saved_provider(val.get("provider_name"), val.get("provider_official"))
        res = {
            "input_per_m": float(val.get("input_per_m", 1.25)),
            "cache_read_per_m": float(val.get("cache_read_per_m", 0.125)),
            "output_per_m": float(val.get("output_per_m", 10.0)),
            "context_window": int(val.get("context_window", 1000000)),
            "tiers": _extract_tiers(val),
            "provider_name": pname,
            "provider_official": pofficial,
            "source": "online",
            "matchedKey": k,
        }
        if use_cached:
            with _CACHE_LOCK:
                if _RESOLVED_CACHE_SIG == (p_sig, o_sig):
                    _RESOLVED_PRICING_CACHE[(p_sig, o_sig, model_name)] = res
        return res

    default = pricing_cfg.get("default") or {}
    res = {
        "input_per_m": float(default.get("input_per_m", 1.25)),
        "cache_read_per_m": float(default.get("cache_read_per_m", 0.125)),
        "output_per_m": float(default.get("output_per_m", 10.0)),
        "context_window": int(default.get("context_window", 1000000)),
        "tiers": _extract_tiers(default),
        "provider_name": "",
        "provider_official": False,
        "source": "default",
        "matchedKey": "default",
    }
    if use_cached:
        with _CACHE_LOCK:
            if _RESOLVED_CACHE_SIG == (p_sig, o_sig):
                _RESOLVED_PRICING_CACHE[(p_sig, o_sig, model_name)] = res
    return res


def resolve_usd_to_cny(pricing_cfg: dict[str, Any], online_cfg: dict[str, Any]) -> tuple[float, str]:
    """Priority: explicit user custom rate -> synced online rate -> local fallback."""
    if pricing_cfg.get("usd_to_cny_custom"):
        try:
            r = float(pricing_cfg.get("usd_to_cny") or 7.25)
            if 0.1 <= r <= 1000:
                return round(r, 4), "custom"
        except Exception:
            pass
    try:
        online_r = float((online_cfg or {}).get("usdToCny") or 0)
        if 0.1 <= online_r <= 1000:
            return round(online_r, 4), "online"
    except Exception:
        pass
    try:
        fallback_r = float(pricing_cfg.get("usd_to_cny") or 7.25)
        if 0.1 <= fallback_r <= 1000:
            return round(fallback_r, 4), "default"
    except Exception:
        pass
    return 7.25, "default"


def maybe_trigger_background_sync(online_cfg: dict[str, Any]) -> None:
    """Silently schedule delayed background sync of online FX/prices once per 24h without contending startup."""
    global _AUTO_SYNC_STARTED
    synced_at_ms = int((online_cfg or {}).get("syncedAt") or 0)
    has_fx = float((online_cfg or {}).get("usdToCny") or 0) > 0
    if synced_at_ms > 0 and has_fx and (time.time() - synced_at_ms / 1000.0) < AUTO_SYNC_INTERVAL_S:
        return
    with _AUTO_SYNC_LOCK:
        if _AUTO_SYNC_STARTED:
            return
        _AUTO_SYNC_STARTED = True

    def _worker() -> None:
        try:
            latest = load_online_pricing()
            s_ms = int((latest or {}).get("syncedAt") or 0)
            s_fx = float((latest or {}).get("usdToCny") or 0) > 0
            if s_ms > 0 and s_fx and (time.time() - s_ms / 1000.0) < AUTO_SYNC_INTERVAL_S:
                return
            sync_online_pricing()
        except Exception:
            pass

    timer = threading.Timer(AUTO_SYNC_DELAY_S, _worker)
    timer.daemon = True
    timer.start()


def save_model_pricing_override(args: dict[str, Any]) -> dict[str, Any]:
    cfg = load_json_safe(PRICING_PATH, {})
    if not isinstance(cfg, dict):
        cfg = {}
    if not isinstance(cfg.get("models"), dict):
        cfg["models"] = {}

    if "usdToCny" in args and args["usdToCny"] is not None:
        rate = float(args["usdToCny"])
        if 0.1 <= rate <= 1000:
            cfg["usd_to_cny"] = round(rate, 4)
            cfg["usd_to_cny_custom"] = bool(args.get("customRate", True))

    model_key = str(args.get("modelKey") or "").strip()
    if model_key:
        existing = cfg["models"].get(model_key) if isinstance(cfg["models"].get(model_key), dict) else {}
        in_m = max(0.0, float(args.get("inputPerM", existing.get("input_per_m", 1.25))))
        cache_m = max(0.0, float(args.get("cacheReadPerM", existing.get("cache_read_per_m", 0.125))))
        out_m = max(0.0, float(args.get("outputPerM", existing.get("output_per_m", 10.0))))
        ctx_win = int(args.get("contextWindow") or existing.get("context_window") or 1000000)
        entry: dict[str, Any] = {
            "input_per_m": round(in_m, 4),
            "cache_read_per_m": round(cache_m, 4),
            "output_per_m": round(out_m, 4),
            "context_window": max(1000, ctx_win),
        }
        provider_name = str(args.get("providerName") if args.get("providerName") is not None else existing.get("provider_name") or "").strip()
        if provider_name:
            entry["provider_name"] = provider_name
        if "providerOfficial" in args:
            entry["provider_official"] = bool(args.get("providerOfficial"))
        elif "provider_official" in existing:
            entry["provider_official"] = bool(existing.get("provider_official"))
        raw_tiers = args.get("tiers")
        if isinstance(raw_tiers, list):
            parsed_tiers = _extract_tiers({"tiers": raw_tiers, "input_per_m": in_m, "cache_read_per_m": cache_m, "output_per_m": out_m})
            if parsed_tiers:
                entry["tiers"] = parsed_tiers
        else:
            existing_tiers = _extract_tiers(existing)
            if existing_tiers:
                entry["tiers"] = existing_tiers
        cfg["models"][model_key] = entry

    save_json_safe(PRICING_PATH, cfg)
    with _CACHE_LOCK:
        _PRICING_CACHE["rev"] = int(_PRICING_CACHE.get("rev") or 0) + 1
        _PRICING_CACHE["sig"] = None
        _RESOLVED_PRICING_CACHE.clear()
        _TODAY_CACHE["data"] = None
    return {"ok": True, "modelKey": model_key, "usdToCny": cfg.get("usd_to_cny", 7.25)}


def _fetch_json(url: str, timeout: float = 8.0) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "antigravity-telemetry-panel/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def fetch_usd_to_cny() -> tuple[float | None, str]:
    try:
        data = _fetch_json(FX_PRIMARY_URL, timeout=6.0)
        rate = float((data.get("rates") or {}).get("CNY") or 0)
        if 0.1 <= rate <= 1000:
            return round(rate, 4), "open.er-api"
    except Exception:
        pass
    try:
        data = _fetch_json(FX_FALLBACK_URL, timeout=6.0)
        rate = float((data.get("rates") or {}).get("CNY") or 0)
        if 0.1 <= rate <= 1000:
            return round(rate, 4), "frankfurter"
    except Exception:
        pass
    return None, ""


def _parse_openrouter_tiers(pr: dict[str, Any], base_in: float, base_cache: float, base_out: float) -> list[dict[str, Any]]:
    tiers: list[dict[str, Any]] = []
    overrides = pr.get("overrides")
    if not isinstance(overrides, list):
        return tiers
    seen: set[int] = set()
    for ov in overrides:
        if not isinstance(ov, dict):
            continue
        try:
            th = int(ov.get("min_prompt_tokens") or 0)
            if th <= 0 or th in seen:
                continue
            t_in = round(max(0.0, float(ov["prompt"])) * 1_000_000, 4) if ov.get("prompt") not in (None, "") else base_in
            t_out = round(max(0.0, float(ov["completion"])) * 1_000_000, 4) if ov.get("completion") not in (None, "") else base_out
            if ov.get("input_cache_read") not in (None, ""):
                t_cache = round(max(0.0, float(ov["input_cache_read"])) * 1_000_000, 4)
            elif base_in > 0 and base_cache > 0:
                t_cache = round(t_in * (base_cache / base_in), 4)
            else:
                t_cache = 0.0
            seen.add(th)
            tiers.append({"threshold": th, "input_per_m": t_in, "cache_read_per_m": t_cache, "output_per_m": t_out})
        except Exception:
            continue
    tiers.sort(key=lambda x: x["threshold"])
    return tiers


def _parse_litellm_tiers(val: dict[str, Any], base_in: float, base_cache: float, base_out: float) -> list[dict[str, Any]]:
    tiers: list[dict[str, Any]] = []
    seen: set[int] = set()

    tp = val.get("tiered_pricing")
    if isinstance(tp, list):
        for item in tp:
            if not isinstance(item, dict):
                continue
            rng = item.get("range")
            if not isinstance(rng, list) or not rng:
                continue
            try:
                th = int(float(rng[0]))
                if th <= 0 or th in seen:
                    continue
                t_in = round(max(0.0, float(item.get("input_cost_per_token", base_in / 1_000_000.0))) * 1_000_000, 4)
                t_out = round(max(0.0, float(item.get("output_cost_per_token", base_out / 1_000_000.0))) * 1_000_000, 4)
                c_raw = item.get("cache_read_input_token_cost")
                if c_raw is not None:
                    t_cache = round(max(0.0, float(c_raw)) * 1_000_000, 4)
                elif base_in > 0 and base_cache > 0:
                    t_cache = round(t_in * (base_cache / base_in), 4)
                else:
                    t_cache = 0.0
                seen.add(th)
                tiers.append({"threshold": th, "input_per_m": t_in, "cache_read_per_m": t_cache, "output_per_m": t_out})
            except Exception:
                continue

    for fk, fv in val.items():
        m = _ABOVE_K_INPUT_RE.match(str(fk))
        if not m or fv is None:
            continue
        try:
            k_num = int(m.group(1))
            th = k_num * 1000
            if th <= 0 or th in seen:
                continue
            t_in = round(max(0.0, float(fv)) * 1_000_000, 4)
            out_raw = val.get(f"output_cost_per_token_above_{k_num}k_tokens")
            t_out = round(max(0.0, float(out_raw)) * 1_000_000, 4) if out_raw is not None else base_out
            c_raw = val.get(f"cache_read_input_token_cost_above_{k_num}k_tokens")
            if c_raw is not None:
                t_cache = round(max(0.0, float(c_raw)) * 1_000_000, 4)
            elif base_in > 0 and base_cache > 0:
                t_cache = round(t_in * (base_cache / base_in), 4)
            else:
                t_cache = 0.0
            seen.add(th)
            tiers.append({"threshold": th, "input_per_m": t_in, "cache_read_per_m": t_cache, "output_per_m": t_out})
        except Exception:
            continue

    tiers.sort(key=lambda x: x["threshold"])
    return tiers


_OFFICIAL_LT_PROVIDERS = {
    "anthropic", "openai", "gemini", "google", "google_ai_studio",
    "deepseek", "xai", "mistral", "cohere", "groq", "zhipu", "minimax",
}
_OFFICIAL_OR_PROVIDERS = {
    "anthropic", "openai", "google ai studio", "google", "deepseek", "xai", "mistral", "cohere", "minimax",
}


def _is_official_or_endpoint(provider_name: str, tag: str, or_slug: str) -> bool:
    pn = (provider_name or "").strip().lower()
    tg = (tag or "").strip().lower()
    author = (or_slug.split("/", 1)[0] if "/" in or_slug else "").lower()
    if any(x in tg for x in ("flex", "priority", "batch", "bedrock", "vertex", "azure")):
        return False
    if any(x in pn for x in ("bedrock", "vertex", "azure", "cloudflare", "fireworks", "together", "deepinfra")):
        return False
    if author and (pn == author or pn.startswith(author) or pn in _OFFICIAL_OR_PROVIDERS):
        return True
    return pn in _OFFICIAL_OR_PROVIDERS


_PRETTY_PROVIDER_MAP = {
    "anthropic": "Anthropic",
    "openai": "OpenAI",
    "gemini": "Google Gemini",
    "google": "Google",
    "google_ai_studio": "Google AI Studio",
    "google ai studio": "Google AI Studio",
    "deepseek": "DeepSeek",
    "xai": "xAI",
    "mistral": "Mistral",
    "cohere": "Cohere",
    "groq": "Groq",
    "zhipu": "Zhipu",
    "minimax": "MiniMax",
    "vertex_ai": "Google Vertex",
    "vertex_ai-language-models": "Google Vertex",
    "vertex_ai-anthropic_models": "Google Vertex",
    "azure_ai": "Azure AI",
    "bedrock": "Amazon Bedrock",
}


def _clean_provider_name(name: str, tag: str) -> str:
    raw = (name or tag or "默认").strip()
    tg = (tag or "").strip().lower()
    if "google-vertex" in tg or raw.lower().startswith("vertex_ai"):
        return "Google Vertex"
    pretty = _PRETTY_PROVIDER_MAP.get(raw.lower())
    return pretty if pretty else raw


def _normalize_saved_provider(name: Any, official: Any) -> tuple[str, bool]:
    raw = str(name or "").strip()
    is_off = bool(official)
    for suffix in ("（官方）", "(官方)"):
        if raw.endswith(suffix):
            raw = raw[: -len(suffix)].strip()
            is_off = True
    cleaned = _clean_provider_name(raw, "") if raw else ""
    return cleaned, is_off


def _provider_label_cn(name: str, tag: str, is_official: bool) -> str:
    return _clean_provider_name(name, tag)


def _tiers_to_camel(tiers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "threshold": int(t["threshold"]),
            "inputPerM": float(t["input_per_m"]),
            "cacheReadPerM": float(t["cache_read_per_m"]),
            "outputPerM": float(t["output_per_m"]),
        }
        for t in tiers
    ]


def _serialize_provider_option(
    pid: str,
    label: str,
    is_official: bool,
    in_m: float,
    cache_m: float,
    out_m: float,
    ctx_win: int,
    tiers: list[dict[str, Any]],
) -> dict[str, Any]:
    return {
        "id": pid,
        "label": label,
        "isOfficial": is_official,
        "inputPerM": round(max(0.0, in_m), 4),
        "cacheReadPerM": round(max(0.0, cache_m), 4),
        "outputPerM": round(max(0.0, out_m), 4),
        "contextWindow": max(1000, int(ctx_win)),
        "tiers": _tiers_to_camel(tiers),
    }


def _collect_model_providers(
    model_query: str,
    matched_key: str,
    matched_val: dict[str, Any],
    lt_payload: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """Gather all available provider options for a model, prioritizing official direct providers."""
    providers: list[dict[str, Any]] = []
    seen_sigs: set[tuple[str, float, float, float]] = set()
    or_slug = str(matched_val.get("or_id") or "")

    if or_slug:
        try:
            ep_url = f"{OPENROUTER_MODELS_URL}/{urllib.parse.quote(or_slug, safe='/')}/endpoints"
            ep_payload = _fetch_json(ep_url, timeout=6.0)
            for ep in ((ep_payload.get("data") or {}).get("endpoints") or []):
                if not isinstance(ep, dict):
                    continue
                pr = ep.get("pricing") or {}
                if not isinstance(pr, dict):
                    continue
                try:
                    in_m = round(max(0.0, float(pr.get("prompt") or 0)) * 1_000_000, 4)
                    out_m = round(max(0.0, float(pr.get("completion") or 0)) * 1_000_000, 4)
                    c_raw = pr.get("input_cache_read")
                    cache_m = round(max(0.0, float(c_raw)) * 1_000_000, 4) if c_raw not in (None, "") else 0.0
                except Exception:
                    continue
                pname = str(ep.get("provider_name") or ep.get("name") or "")
                tag = str(ep.get("tag") or "")
                is_off = _is_official_or_endpoint(pname, tag, or_slug)
                tag_tail = tag.split("/")[-1] if "/" in tag else ""
                is_spec = tag_tail.lower() in ("flex", "priority", "batch")
                label = _provider_label_cn(pname, tag, is_off) + (f" [{tag_tail}]" if is_spec else "")
                ctx_w = int(ep.get("context_length") or matched_val.get("context_window") or 1000000)
                tiers = _parse_openrouter_tiers(pr, in_m, cache_m, out_m)
                if not tiers and matched_val.get("tiers"):
                    tiers = list(matched_val.get("tiers") or [])
                sig = (label, in_m, cache_m, out_m)
                if sig not in seen_sigs:
                    seen_sigs.add(sig)
                    providers.append(_serialize_provider_option(f"or:{tag or pname}", label, is_off, in_m, cache_m, out_m, ctx_w, tiers))
        except Exception:
            pass

    if isinstance(lt_payload, dict):
        q_canon = _strip_effort_suffix(_canonical_version_key(matched_key or model_query))
        for raw_k, val in lt_payload.items():
            if not isinstance(val, dict):
                continue
            if _REGION_PREFIX_RE.match(str(raw_k)):
                continue
            k_canon = _canonical_version_key(str(raw_k))
            if k_canon != q_canon:
                continue
            try:
                in_raw = val.get("input_cost_per_token")
                out_raw = val.get("output_cost_per_token")
                if in_raw is None or out_raw is None:
                    continue
                in_m = round(max(0.0, float(in_raw)) * 1_000_000, 4)
                out_m = round(max(0.0, float(out_raw)) * 1_000_000, 4)
                c_raw = val.get("cache_read_input_token_cost")
                cache_m = round(max(0.0, float(c_raw)) * 1_000_000, 4) if c_raw is not None else 0.0
            except Exception:
                continue
            lt_prov = str(val.get("litellm_provider") or "").strip()
            is_off = lt_prov.lower() in _OFFICIAL_LT_PROVIDERS and not _NON_STANDARD_SUFFIX_RE.search(str(raw_k))
            label = _clean_provider_name(lt_prov or str(raw_k), "")
            ctx_w = int(val.get("max_input_tokens") or val.get("max_tokens") or matched_val.get("context_window") or 1000000)
            tiers = _parse_litellm_tiers(val, in_m, cache_m, out_m)
            if not tiers and matched_val.get("tiers") and abs(in_m - float(matched_val.get("input_per_m") or 0)) < 1e-6:
                tiers = list(matched_val.get("tiers") or [])
            sig = (label, in_m, cache_m, out_m)
            if sig not in seen_sigs:
                seen_sigs.add(sig)
                providers.append(_serialize_provider_option(f"lt:{raw_k}", label, is_off, in_m, cache_m, out_m, ctx_w, tiers))

    if not providers:
        providers.append(
            _serialize_provider_option(
                "cached:default",
                str(matched_val.get("provider_name") or "在线参考价"),
                False,
                float(matched_val.get("input_per_m", 1.25)),
                float(matched_val.get("cache_read_per_m", 0.0)),
                float(matched_val.get("output_per_m", 10.0)),
                int(matched_val.get("context_window", 1000000)),
                list(matched_val.get("tiers") or []),
            )
        )

    def _sort_key(opt: dict[str, Any]) -> tuple[int, int, str]:
        lbl = str(opt.get("label") or "").lower()
        is_spec = 1 if any(x in lbl for x in ("[flex]", "[priority]", "[batch]")) else 0
        return (0 if opt.get("isOfficial") else 1, is_spec, lbl)

    providers.sort(key=_sort_key)
    return providers


def sync_online_pricing(model_query: str = "") -> dict[str, Any]:
    """Fetch public API pricing + live USD/CNY FX rate, cache to online_prices.json, and resolve providers + dynamic tiers."""
    models: dict[str, dict[str, Any]] = {}
    canon_index: dict[str, str] = {}
    provider = ""
    errors: list[str] = []

    fx_rate, fx_provider = fetch_usd_to_cny()

    try:
        payload = _fetch_json(OPENROUTER_MODELS_URL, timeout=8.0)
        for item in payload.get("data") or []:
            raw_id = str(item.get("id") or "")
            if _NON_STANDARD_SUFFIX_RE.search(raw_id) or _REGION_PREFIX_RE.match(raw_id):
                continue
            mid = _normalize_model_key(raw_id)
            pr = item.get("pricing") or {}
            if not mid or not isinstance(pr, dict):
                continue
            try:
                in_tok = float(pr.get("prompt") or 0)
                out_tok = float(pr.get("completion") or 0)
                if in_tok < 0 or out_tok < 0:
                    continue
                cache_raw = pr.get("input_cache_read")
                in_m = round(in_tok * 1_000_000, 4)
                out_m = round(out_tok * 1_000_000, 4)
                cache_m = round(max(0.0, float(cache_raw)) * 1_000_000, 4) if cache_raw not in (None, "") else 0.0
                ctx = int(item.get("context_length") or 1000000)
                entry: dict[str, Any] = {
                    "input_per_m": in_m,
                    "cache_read_per_m": cache_m,
                    "output_per_m": out_m,
                    "context_window": max(1000, ctx),
                    "or_id": raw_id,
                    "provider_name": "OpenRouter",
                    "provider_official": False,
                }
                tiers = _parse_openrouter_tiers(pr, in_m, cache_m, out_m)
                if tiers:
                    entry["tiers"] = tiers
                models[mid] = entry
                canon_index.setdefault(_canonical_version_key(mid), mid)
            except Exception:
                continue
        if models:
            provider = "OpenRouter"
    except Exception as exc:
        errors.append(f"OpenRouter: {exc}")

    lt_payload: dict[str, Any] | None = None
    try:
        raw_lt = _fetch_json(LITELLM_PRICES_URL, timeout=8.0)
        if isinstance(raw_lt, dict):
            lt_payload = raw_lt
            added_from_litellm = 0
            lt_items = sorted(
                raw_lt.items(),
                key=lambda kv: (
                    1 if _REGION_PREFIX_RE.match(str(kv[0])) else 0,
                    1 if _NON_STANDARD_SUFFIX_RE.search(str(kv[0])) else 0,
                    0 if (isinstance(kv[1], dict) and str(kv[1].get("litellm_provider") or "").lower() in _OFFICIAL_LT_PROVIDERS) else 1,
                    1 if "/" in str(kv[0]) else 0,
                ),
            )
            for raw_k, val in lt_items:
                if not isinstance(val, dict):
                    continue
                if _REGION_PREFIX_RE.match(str(raw_k)) or _NON_STANDARD_SUFFIX_RE.search(str(raw_k)):
                    continue
                in_tok = val.get("input_cost_per_token")
                out_tok = val.get("output_cost_per_token")
                if in_tok is None or out_tok is None:
                    continue
                mid = _normalize_model_key(str(raw_k))
                if not mid:
                    continue
                try:
                    in_m = round(max(0.0, float(in_tok)) * 1_000_000, 4)
                    out_m = round(max(0.0, float(out_tok)) * 1_000_000, 4)
                    c_raw = val.get("cache_read_input_token_cost")
                    cache_m = round(max(0.0, float(c_raw)) * 1_000_000, 4) if c_raw is not None else 0.0
                    ctx = int(val.get("max_input_tokens") or val.get("max_tokens") or 1000000)
                    lt_prov = str(val.get("litellm_provider") or "").strip()
                    is_official_lt = lt_prov.lower() in _OFFICIAL_LT_PROVIDERS
                    tiers = _parse_litellm_tiers(val, in_m, cache_m, out_m)

                    canon = _canonical_version_key(mid)
                    target_mid = mid if mid in models else canon_index.get(canon)
                    if target_mid and target_mid in models:
                        existing_m = models[target_mid]
                        if tiers and not existing_m.get("tiers"):
                            existing_m["tiers"] = tiers
                        if is_official_lt:
                            existing_m["input_per_m"] = in_m
                            existing_m["output_per_m"] = out_m
                            if c_raw is not None:
                                existing_m["cache_read_per_m"] = cache_m
                            existing_m["provider_name"] = _clean_provider_name(lt_prov, "")
                            existing_m["provider_official"] = True
                    elif canon not in canon_index:
                        entry = {
                            "input_per_m": in_m,
                            "cache_read_per_m": cache_m,
                            "output_per_m": out_m,
                            "context_window": max(1000, ctx),
                            "provider_name": _clean_provider_name(lt_prov, "") if lt_prov else "LiteLLM",
                            "provider_official": bool(is_official_lt),
                        }
                        if tiers:
                            entry["tiers"] = tiers
                        models[mid] = entry
                        canon_index[canon] = mid
                        added_from_litellm += 1
                except Exception:
                    continue
            if not provider and models:
                provider = "LiteLLM"
            elif provider and added_from_litellm > 0:
                provider = f"{provider}+LiteLLM"
    except Exception as exc:
        if not models:
            errors.append(f"LiteLLM: {exc}")

    if not models and fx_rate is None:
        return {"ok": False, "error": "; ".join(errors) or "无法拉取在线价格与汇率"}

    with _SYNC_EXEC_LOCK:
        existing_online = load_online_pricing()
        final_models = models if models else (existing_online.get("models") or {})
        final_fx = fx_rate if fx_rate is not None else existing_online.get("usdToCny")
        final_fx_provider = fx_provider or existing_online.get("fxProvider") or ""
        final_provider = provider or existing_online.get("provider") or ""
        synced_at = int(time.time() * 1000)

        save_json_safe(
            ONLINE_PRICING_PATH,
            {
                "provider": final_provider,
                "syncedAt": synced_at,
                "count": len(final_models),
                "usdToCny": final_fx,
                "fxProvider": final_fx_provider,
                "models": final_models,
            },
        )
        with _CACHE_LOCK:
            _ONLINE_CACHE["rev"] = int(_ONLINE_CACHE.get("rev") or 0) + 1
            _ONLINE_CACHE["sig"] = None
            _RESOLVED_PRICING_CACHE.clear()
            _TODAY_CACHE["data"] = None

    matched_model = None
    if model_query and final_models:
        hit = _match_from_map(model_query, final_models)
        if hit:
            mk, mv = hit
            providers_list = _collect_model_providers(model_query, mk, mv, lt_payload)
            default_prov = providers_list[0]
            matched_model = {
                "matchedKey": mk,
                "providerName": default_prov["label"],
                "providerOfficial": bool(default_prov.get("isOfficial")),
                "inputPerM": default_prov["inputPerM"],
                "cacheReadPerM": default_prov["cacheReadPerM"],
                "outputPerM": default_prov["outputPerM"],
                "contextWindow": default_prov["contextWindow"],
                "tiers": default_prov["tiers"],
                "providers": providers_list,
            }

    return {
        "ok": True,
        "provider": final_provider,
        "count": len(final_models),
        "usdToCny": final_fx,
        "fxProvider": final_fx_provider,
        "matchedModel": matched_model,
        "queriedModel": model_query,
        "syncedAt": synced_at,
    }


def calc_cost_usd(
    input_tok: int,
    cache_tok: int,
    output_tok: int,
    pricing: dict[str, Any],
) -> tuple[float, int]:
    """Calculate step cost in USD using synced/configured dynamic tiers. Returns (usd, matched_threshold)."""
    tiers = pricing.get("tiers") or _extract_tiers(pricing)
    prompt_tok = input_tok + cache_tok
    matched_tier: dict[str, Any] | None = None
    for t in tiers:
        if prompt_tok > int(t.get("threshold") or 0):
            matched_tier = t

    if matched_tier is not None:
        in_p = float(matched_tier.get("input_per_m", pricing.get("input_per_m", 1.25)))
        cache_p = float(matched_tier.get("cache_read_per_m", pricing.get("cache_read_per_m", 0.0)))
        out_p = float(matched_tier.get("output_per_m", pricing.get("output_per_m", 10.0)))
        return (input_tok * in_p + cache_tok * cache_p + output_tok * out_p) / 1_000_000.0, int(matched_tier["threshold"])

    in_p = float(pricing.get("input_per_m", 1.25))
    cache_p = float(pricing.get("cache_read_per_m", 0.125))
    out_p = float(pricing.get("output_per_m", 10.0))
    return (input_tok * in_p + cache_tok * cache_p + output_tok * out_p) / 1_000_000.0, 0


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


def read_transcript(path: Path, *, cache: bool = True) -> list[dict[str, Any]]:
    try:
        st = path.stat()
    except Exception:
        return []
    key = str(path)
    mtime_ns = int(st.st_mtime_ns)
    size = int(st.st_size)
    if cache:
        cached = _TRANSCRIPT_CACHE.get(key)
        if cached is not None and cached[0] == mtime_ns and cached[1] == size:
            return cached[2]

    out: list[dict[str, Any]] = []
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fp:
            loads = json.loads
            for line in fp:
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(loads(line))
                except Exception:
                    continue
    except Exception:
        return []

    if cache:
        if key in _TRANSCRIPT_CACHE:
            _TRANSCRIPT_CACHE.pop(key, None)
        elif len(_TRANSCRIPT_CACHE) >= _MAX_TRANSCRIPT_CACHE:
            oldest = next(iter(_TRANSCRIPT_CACHE))
            _TRANSCRIPT_CACHE.pop(oldest, None)
        _TRANSCRIPT_CACHE[key] = (mtime_ns, size, out)
    return out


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
    pricing_cfg: dict[str, Any],
    online_cfg: dict[str, Any],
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
    use_bundle_cache = (
        pricing_cfg is _PRICING_CACHE.get("data")
        and online_cfg is _ONLINE_CACHE.get("data")
    )
    p_sig = _PRICING_CACHE.get("sig") if use_bundle_cache else None
    o_sig = _ONLINE_CACHE.get("sig") if use_bundle_cache else None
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
        if use_bundle_cache:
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
            p_pricing = resolve_model_pricing(p_model, pricing_cfg, online_cfg)
            step_usd, _ = calc_cost_usd(p_in, p_cache, p_out, p_pricing)
            conv_cost_usd += step_usd
            conv_tokens += p_in + p_cache + p_out

        if use_bundle_cache:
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
    if use_bundle_cache:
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
    pricing_cfg, _, _ = _load_pricing_bundle()
    online_cfg, _, _ = _load_online_bundle()
    maybe_trigger_background_sync(online_cfg)
    usd_to_cny, rate_source = resolve_usd_to_cny(pricing_cfg, online_cfg)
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
            cached_tx = _TRANSCRIPT_CACHE.get(str(tx_path))
            if cached_tx is not None and cached_tx[0] == mtime_ns and cached_tx[1] == size:
                title = extract_title(cached_tx[2][:5], cid)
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

    online_meta = {
        "provider": online_cfg.get("provider") or "",
        "count": int(online_cfg.get("count") or 0),
        "syncedAt": int(online_cfg.get("syncedAt") or 0),
        "usdToCny": online_cfg.get("usdToCny"),
        "fxProvider": online_cfg.get("fxProvider") or "",
    }

    if target_path is None:
        today_totals = collect_today_totals(pricing_cfg, online_cfg, usd_to_cny, scanned_convs=scanned)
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
        pricing_cfg,
        online_cfg,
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
        p_pricing = resolve_model_pricing(p_model, pricing_cfg, online_cfg)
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
    ctx_window = int(resolve_model_pricing("", pricing_cfg, online_cfg).get("context_window") or 1_000_000)
    active_pricing = resolve_model_pricing("", pricing_cfg, online_cfg)
    if planner_steps:
        last_p = planner_steps[-1][1]
        latest_model = str(last_p.get("model") or "unknown")
        active_pricing = resolve_model_pricing(latest_model, pricing_cfg, online_cfg)
        live_ctx_win = last_p.get("context_window") or last_p.get("max_context_tokens")
        ctx_window = int(live_ctx_win or active_pricing.get("context_window") or 1_000_000)
        latest_prompt_tok = int(last_p.get("input_tokens") or 0) + int(last_p.get("cache_read_tokens") or 0)
        ctx_used_tok = latest_prompt_tok + int(last_p.get("output_tokens") or 0)

    tiers_list = active_pricing.get("tiers") or []
    active_tier_cfg: dict[str, Any] | None = None
    for tc in tiers_list:
        if latest_prompt_tok > int(tc.get("threshold") or 0):
            active_tier_cfg = tc
    tier_threshold = int(active_tier_cfg["threshold"]) if active_tier_cfg is not None else 0
    tier_active = active_tier_cfg is not None
    eff_in = float(active_tier_cfg["input_per_m"]) if active_tier_cfg is not None else active_pricing["input_per_m"]
    eff_cache = float(active_tier_cfg["cache_read_per_m"]) if active_tier_cfg is not None else active_pricing["cache_read_per_m"]
    eff_out = float(active_tier_cfg["output_per_m"]) if active_tier_cfg is not None else active_pricing["output_per_m"]
    ctx_pct = min(ctx_used_tok / ctx_window * 100.0, 100.0) if ctx_window > 0 else 0.0

    # Latency & token speed from hook state + live DB timestamp (anchored to latest USER_EXPLICIT step)
    db_meta = db_map.get(target_id) or {}
    last_user_step_idx = (
        entries[last_turn_entry_idx].get("step_index") if last_turn_entry_idx >= 0 else None
    )
    u_ts = parse_iso_ts(entries[last_turn_entry_idx].get("created_at")) if last_turn_entry_idx >= 0 else None
    db_user_ts = parse_iso_ts(db_meta.get("last_user_input_time"))
    db_user_idx = db_meta.get("last_user_input_step_index")
    if (
        db_user_ts
        and last_user_step_idx is not None
        and db_user_idx == last_user_step_idx
    ):
        u_ts = db_user_ts
    state_matches_turn = (
        last_user_step_idx is not None and state.get("last_user_step_idx") == last_user_step_idx
    )

    turn_start_ts = float(state.get("turn_start_ts") or 0.0) if state_matches_turn else 0.0
    if u_ts and (turn_start_ts <= 0 or abs(turn_start_ts - u_ts) > 2.0):
        # Prefer the authoritative USER_INPUT timestamp when hook state was missing or shifted
        turn_start_ts = u_ts
    turn_end_ts = float(state.get("turn_end_ts") or 0.0) if state_matches_turn else 0.0
    turn_model_s = float(state.get("turn_model_s") or 0.0) if state_matches_turn else 0.0
    last_hook_ts = float(state.get("last_hook_ts") or 0.0) if state_matches_turn else 0.0
    now = time.time()
    hook_in_flight = bool(
        state_matches_turn
        and state.get("in_flight")
        and last_hook_ts > 0
        and (now - last_hook_ts) < 600
    )

    try:
        file_age_s = now - target_path.stat().st_mtime
    except Exception:
        file_age_s = 9999.0

    # Unified turn-completion state machine covering:
    # 1) Normal PLANNER_RESPONSE completion (no tool_calls & DONE)
    # 2) Built-in system commands without PLANNER_RESPONSE (e.g. /compact -> CHECKPOINT DONE)
    # 3) User cancellation (CANCELED on last turn step or last planner step)
    # 4) Terminal errors (ERROR_MESSAGE or ERROR/INVALID without active retry)
    # 5) Local/no-op commands or stalled turns (strict idle grace instead of ticking for 5 min)
    turn_entries = entries[last_turn_entry_idx + 1:] if last_turn_entry_idx >= 0 else entries
    last_turn_step = turn_entries[-1] if turn_entries else None
    last_planner_idx = planner_steps[-1][0] if planner_steps else -1
    last_planner_item = planner_steps[-1][1] if planner_steps else None
    last_planner_in_turn = (
        last_planner_item if (last_planner_item is not None and last_planner_idx > last_turn_entry_idx) else None
    )

    db_status = str(db_meta.get("status") or "")
    has_live_run_status = db_status in ("CASCADE_RUN_STATUS_RUNNING", "CASCADE_RUN_STATUS_IDLE")

    turn_finished = False
    if has_live_run_status:
        turn_finished = db_status == "CASCADE_RUN_STATUS_IDLE"
    else:
        wakeup_pending = (
            last_turn_step is not None
            and last_turn_step.get("type") == "SYSTEM_MESSAGE"
            and file_age_s < 30
        )
        if not hook_in_flight and not wakeup_pending:
            if last_planner_in_turn is not None:
                lp_status = str(last_planner_in_turn.get("status") or "")
                if not last_planner_in_turn.get("tool_calls") and lp_status == "DONE":
                    turn_finished = True
                elif lp_status == "CANCELED":
                    turn_finished = True

            if not turn_finished and last_turn_step is not None:
                lt_type = str(last_turn_step.get("type") or "")
                lt_status = str(last_turn_step.get("status") or "")
                if lt_type == "CHECKPOINT" and lt_status == "DONE":
                    turn_finished = True
                elif lt_status == "CANCELED":
                    turn_finished = True
                elif (lt_type == "ERROR_MESSAGE" or lt_status in ("ERROR", "INVALID")) and file_age_s >= 10:
                    turn_finished = True

    is_running = False
    turn_latency_s = 0.0

    if turn_finished:
        # Never use time.time() once the turn is finished so latency freezes cleanly.
        end_step = last_turn_step or last_planner_in_turn
        step_end_ts = parse_iso_ts(end_step.get("created_at")) if end_step is not None else None
        if turn_start_ts > 0 and turn_end_ts >= turn_start_ts:
            turn_latency_s = turn_end_ts - turn_start_ts
        elif turn_start_ts > 0 and step_end_ts and step_end_ts >= turn_start_ts:
            turn_latency_s = max(step_end_ts - turn_start_ts, turn_model_s)
        else:
            turn_latency_s = turn_model_s
    else:
        ref_start = turn_start_ts
        active_now = False
        if ref_start > 0:
            if has_live_run_status:
                active_now = db_status == "CASCADE_RUN_STATUS_RUNNING"
            elif hook_in_flight:
                active_now = True
            elif not turn_entries:
                # USER_INPUT with no subsequent step yet: short grace for local/slash commands
                active_now = file_age_s < 15
            else:
                lt_type = str(last_turn_step.get("type") or "") if last_turn_step else ""
                lt_status = str(last_turn_step.get("status") or "") if last_turn_step else ""
                waiting_on_tool = (
                    (lt_type == "PLANNER_RESPONSE" and bool(last_turn_step.get("tool_calls")))
                    or (lt_type == "GENERIC" and lt_status == "RUNNING")
                )
                active_now = file_age_s < (300 if waiting_on_tool else 30)

        if active_now:
            is_running = True
            turn_latency_s = max(now - ref_start, 0.0)
        elif ref_start > 0 and turn_end_ts >= ref_start:
            turn_latency_s = turn_end_ts - ref_start
        elif ref_start > 0 and last_turn_step is not None:
            step_end_ts = parse_iso_ts(last_turn_step.get("created_at"))
            turn_latency_s = max((step_end_ts - ref_start) if (step_end_ts and step_end_ts >= ref_start) else 0.0, turn_model_s)
        else:
            turn_latency_s = turn_model_s

    turn_out_timed = int(state.get("turn_output_tok") or 0) if state_matches_turn else 0
    turn_tok_per_s = (turn_out_timed / turn_model_s) if turn_model_s > 0 else 0.0

    total_model_s = float(state.get("total_model_s") or 0.0)
    total_out_timed = int(state.get("total_output_tok_timed") or 0)
    session_tok_per_s = (total_out_timed / total_model_s) if total_model_s > 0 else 0.0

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
        "activePricing": {
            "inputPerM": eff_in,
            "cacheReadPerM": eff_cache,
            "outputPerM": eff_out,
            "baseInputPerM": active_pricing["input_per_m"],
            "baseCacheReadPerM": active_pricing["cache_read_per_m"],
            "baseOutputPerM": active_pricing["output_per_m"],
            "hasTier": bool(tiers_list),
            "tierActive": tier_active,
            "tierThreshold": tier_threshold,
            "tiers": _tiers_to_camel(tiers_list),
            "providerName": active_pricing.get("provider_name") or "",
            "providerOfficial": bool(active_pricing.get("provider_official")),
            "contextWindow": active_pricing["context_window"],
            "source": active_pricing["source"],
            "matchedKey": active_pricing["matchedKey"],
            "suggestedKey": _strip_effort_suffix(_normalize_model_key(latest_model)) or latest_model,
        },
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
        "updatedAt": int(now * 1000),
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
            res_obj = save_model_pricing_override(args)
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
            res_obj = sync_online_pricing(str(args.get("modelKey") or ""))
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
