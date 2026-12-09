#!/usr/bin/env python3
"""Zero-dependency MCP stdio server for the Antigravity Telemetry Panel MCP App."""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any


PLUGIN_ROOT = Path(__file__).resolve().parent
HTML_PATH = Path(os.environ.get("TELEMETRY_PANEL_HTML") or (PLUGIN_ROOT / "panel.html"))
PRICING_PATH = PLUGIN_ROOT / "pricing.json"
ONLINE_PRICING_PATH = PLUGIN_ROOT / "online_prices.json"
SETTINGS_PATH = PLUGIN_ROOT / "settings.json"
BRAIN_DIR = Path.home() / ".gemini" / "antigravity" / "brain"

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

_TODAY_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
_ONLINE_CACHE: dict[str, Any] = {"mtime": -1.0, "data": {}}
_AUTO_SYNC_LOCK = threading.Lock()
_AUTO_SYNC_STARTED = False


def load_json_safe(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def save_json_safe(path: Path, data: Any) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def get_refresh_interval_ms() -> int:
    cfg = load_json_safe(SETTINGS_PATH, {})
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
    save_json_safe(SETTINGS_PATH, cfg)
    return clamped


def parse_iso_ts(value: str | None) -> float | None:
    if not value:
        return None
    try:
        if value.endswith("Z"):
            value = value[:-1] + "+00:00"
        return dt.datetime.fromisoformat(value).timestamp()
    except Exception:
        return None


def load_online_pricing() -> dict[str, Any]:
    if not ONLINE_PRICING_PATH.is_file():
        return {}
    try:
        mtime = ONLINE_PRICING_PATH.stat().st_mtime
    except Exception:
        return {}
    if _ONLINE_CACHE.get("mtime") == mtime:
        return _ONLINE_CACHE.get("data") or {}
    data = load_json_safe(ONLINE_PRICING_PATH, {})
    if not isinstance(data, dict):
        data = {}
    _ONLINE_CACHE["mtime"] = mtime
    _ONLINE_CACHE["data"] = data
    return data


def _normalize_model_key(name: str) -> str:
    s = (name or "").strip().lower()
    if "/" in s:
        s = s.split("/", 1)[1]
    if ":" in s:
        s = s.split(":", 1)[0]
    return s


def _strip_effort_suffix(name: str) -> str:
    return re.sub(r"-(low|medium|high|max|minimal|thinking)$", "", name)


def _match_from_map(model_name: str, table: dict[str, Any]) -> tuple[str, dict[str, float]] | None:
    if not table or not model_name:
        return None
    norm = _normalize_model_key(model_name)
    stripped = _strip_effort_suffix(norm)
    lower_map = {k.lower(): (k, v) for k, v in table.items() if isinstance(v, dict)}

    for cand in (norm, stripped):
        if cand in lower_map:
            return lower_map[cand]

    best_key = ""
    best_pair = None
    for k_lower, pair in lower_map.items():
        if (norm.startswith(k_lower) or stripped.startswith(k_lower)) and len(k_lower) > len(best_key):
            best_key = k_lower
            best_pair = pair
    return best_pair


def _extract_tier(val: dict[str, Any]) -> dict[str, Any] | None:
    tier = val.get("above_200k")
    if not isinstance(tier, dict):
        return None
    try:
        return {
            "threshold": int(tier.get("threshold", 200000)),
            "input_per_m": float(tier.get("input_per_m", val.get("input_per_m", 1.25))),
            "cache_read_per_m": float(tier.get("cache_read_per_m", val.get("cache_read_per_m", 0.125))),
            "output_per_m": float(tier.get("output_per_m", val.get("output_per_m", 10.0))),
        }
    except Exception:
        return None


def resolve_model_pricing(
    model_name: str,
    pricing_cfg: dict[str, Any],
    online_cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Resolve model pricing with priority: local pricing.json -> online cache -> default."""
    local_models = pricing_cfg.get("models") or {}
    hit = _match_from_map(model_name, local_models)
    if hit:
        k, val = hit
        return {
            "input_per_m": float(val.get("input_per_m", 1.25)),
            "cache_read_per_m": float(val.get("cache_read_per_m", 0.125)),
            "output_per_m": float(val.get("output_per_m", 10.0)),
            "context_window": int(val.get("context_window", 1000000)),
            "above_200k": _extract_tier(val),
            "source": "local",
            "matchedKey": k,
        }

    online_models = (online_cfg or {}).get("models") or {}
    hit = _match_from_map(model_name, online_models)
    if hit:
        k, val = hit
        return {
            "input_per_m": float(val.get("input_per_m", 1.25)),
            "cache_read_per_m": float(val.get("cache_read_per_m", 0.125)),
            "output_per_m": float(val.get("output_per_m", 10.0)),
            "context_window": int(val.get("context_window", 1000000)),
            "above_200k": _extract_tier(val),
            "source": "online",
            "matchedKey": k,
        }

    default = pricing_cfg.get("default") or {}
    return {
        "input_per_m": float(default.get("input_per_m", 1.25)),
        "cache_read_per_m": float(default.get("cache_read_per_m", 0.125)),
        "output_per_m": float(default.get("output_per_m", 10.0)),
        "context_window": int(default.get("context_window", 1000000)),
        "above_200k": _extract_tier(default),
        "source": "default",
        "matchedKey": "default",
    }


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
    """Silently sync online FX rate and public prices once per 24h without blocking UI."""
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
            sync_online_pricing()
        except Exception:
            pass

    threading.Thread(target=_worker, daemon=True).start()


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
        cfg["models"][model_key] = {
            "input_per_m": round(in_m, 4),
            "cache_read_per_m": round(cache_m, 4),
            "output_per_m": round(out_m, 4),
            "context_window": max(1000, ctx_win),
        }
        if isinstance(existing.get("above_200k"), dict):
            cfg["models"][model_key]["above_200k"] = existing["above_200k"]

    save_json_safe(PRICING_PATH, cfg)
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


def sync_online_pricing(model_query: str = "") -> dict[str, Any]:
    """Fetch public API pricing + live USD/CNY FX rate, cache to online_prices.json, and look up model_query."""
    models: dict[str, dict[str, Any]] = {}
    provider = ""
    errors: list[str] = []

    fx_rate, fx_provider = fetch_usd_to_cny()

    try:
        payload = _fetch_json(OPENROUTER_MODELS_URL, timeout=8.0)
        for item in payload.get("data") or []:
            mid = _normalize_model_key(str(item.get("id") or ""))
            pr = item.get("pricing") or {}
            if not mid or not isinstance(pr, dict):
                continue
            try:
                in_tok = float(pr.get("prompt") or 0)
                out_tok = float(pr.get("completion") or 0)
                if in_tok < 0 or out_tok < 0:
                    continue
                cache_raw = pr.get("input_cache_read")
                cache_tok = float(cache_raw) if cache_raw not in (None, "") else in_tok * 0.1
                ctx = int(item.get("context_length") or 1000000)
                models[mid] = {
                    "input_per_m": round(in_tok * 1_000_000, 4),
                    "cache_read_per_m": round(max(0.0, cache_tok) * 1_000_000, 4),
                    "output_per_m": round(out_tok * 1_000_000, 4),
                    "context_window": max(1000, ctx),
                }
            except Exception:
                continue
        if models:
            provider = "OpenRouter"
    except Exception as exc:
        errors.append(f"OpenRouter: {exc}")

    # Supplement tiered (>200k) pricing from LiteLLM when reachable; also serves as fallback if OpenRouter fails
    try:
        payload = _fetch_json(LITELLM_PRICES_URL, timeout=6.0)
        if isinstance(payload, dict):
            added_from_litellm = 0
            for raw_k, val in payload.items():
                if not isinstance(val, dict):
                    continue
                in_tok = val.get("input_cost_per_token")
                out_tok = val.get("output_cost_per_token")
                if in_tok is None or out_tok is None:
                    continue
                mid = _normalize_model_key(str(raw_k))
                if not mid:
                    continue
                try:
                    in_f = float(in_tok)
                    out_f = float(out_tok)
                    cache_f = float(val.get("cache_read_input_token_cost", in_f * 0.1))
                    ctx = int(val.get("max_input_tokens") or val.get("max_tokens") or 1000000)
                    tier_in = val.get("input_cost_per_token_above_200k_tokens")
                    tier_out = val.get("output_cost_per_token_above_200k_tokens")
                    tier_obj = None
                    if tier_in is not None or tier_out is not None:
                        t_in_f = float(tier_in if tier_in is not None else in_f)
                        t_out_f = float(tier_out if tier_out is not None else out_f)
                        t_cache_raw = val.get("cache_read_input_token_cost_above_200k_tokens")
                        t_cache_f = float(t_cache_raw) if t_cache_raw is not None else t_in_f * 0.1
                        tier_obj = {
                            "threshold": 200000,
                            "input_per_m": round(max(0.0, t_in_f) * 1_000_000, 4),
                            "cache_read_per_m": round(max(0.0, t_cache_f) * 1_000_000, 4),
                            "output_per_m": round(max(0.0, t_out_f) * 1_000_000, 4),
                        }
                    if mid in models:
                        if tier_obj and "above_200k" not in models[mid]:
                            models[mid]["above_200k"] = tier_obj
                    else:
                        entry: dict[str, Any] = {
                            "input_per_m": round(max(0.0, in_f) * 1_000_000, 4),
                            "cache_read_per_m": round(max(0.0, cache_f) * 1_000_000, 4),
                            "output_per_m": round(max(0.0, out_f) * 1_000_000, 4),
                            "context_window": max(1000, ctx),
                        }
                        if tier_obj:
                            entry["above_200k"] = tier_obj
                        models[mid] = entry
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
    _ONLINE_CACHE["mtime"] = -1.0
    _TODAY_CACHE["data"] = None

    matched_model = None
    if model_query and final_models:
        hit = _match_from_map(model_query, final_models)
        if hit:
            mk, mv = hit
            matched_model = {
                "matchedKey": mk,
                "inputPerM": float(mv.get("input_per_m", 1.25)),
                "cacheReadPerM": float(mv.get("cache_read_per_m", 0.125)),
                "outputPerM": float(mv.get("output_per_m", 10.0)),
                "contextWindow": int(mv.get("context_window", 1000000)),
                "hasTier": isinstance(mv.get("above_200k"), dict),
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
) -> tuple[float, bool]:
    """Calculate step cost in USD, automatically applying >200k tiered pricing if configured."""
    tier = pricing.get("above_200k")
    prompt_tok = input_tok + cache_tok
    if isinstance(tier, dict) and prompt_tok > int(tier.get("threshold", 200000)):
        in_p = float(tier.get("input_per_m", pricing.get("input_per_m", 1.25)))
        cache_p = float(tier.get("cache_read_per_m", pricing.get("cache_read_per_m", 0.125)))
        out_p = float(tier.get("output_per_m", pricing.get("output_per_m", 10.0)))
        return (input_tok * in_p + cache_tok * cache_p + output_tok * out_p) / 1_000_000.0, True

    in_p = float(pricing.get("input_per_m", 1.25))
    cache_p = float(pricing.get("cache_read_per_m", 0.125))
    out_p = float(pricing.get("output_per_m", 10.0))
    return (input_tok * in_p + cache_tok * cache_p + output_tok * out_p) / 1_000_000.0, False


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


def read_transcript(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    out: list[dict[str, Any]] = []
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fp:
            for line in fp:
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(json.loads(line))
                except Exception:
                    continue
    except Exception:
        return []
    return out


def collect_today_totals(
    pricing_cfg: dict[str, Any],
    online_cfg: dict[str, Any],
    usd_to_cny: float,
) -> dict[str, Any]:
    """Sum estimated cost and tokens across all conversations for the current local day."""
    now = time.time()
    cached = _TODAY_CACHE.get("data")
    if cached is not None and (now - float(_TODAY_CACHE.get("ts") or 0.0)) < 5.0:
        return cached

    local_now = dt.datetime.now().astimezone()
    day_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()

    today_cost_usd = 0.0
    today_tokens = 0
    today_convs = 0

    if BRAIN_DIR.is_dir():
        for conv_dir in BRAIN_DIR.iterdir():
            if not conv_dir.is_dir():
                continue
            tx = conv_dir / ".system_generated" / "logs" / "transcript.jsonl"
            if not tx.is_file():
                continue
            try:
                if tx.stat().st_mtime < day_start:
                    continue
            except Exception:
                continue

            conv_had_today = False
            for item in read_transcript(tx):
                if item.get("type") != "PLANNER_RESPONSE":
                    continue
                ts = parse_iso_ts(item.get("created_at"))
                if ts is None or ts < day_start:
                    continue
                conv_had_today = True
                p_in = int(item.get("input_tokens") or 0)
                p_cache = int(item.get("cache_read_tokens") or 0)
                p_out = int(item.get("output_tokens") or 0)
                p_model = str(item.get("model") or "unknown")
                p_pricing = resolve_model_pricing(p_model, pricing_cfg, online_cfg)
                step_usd, _ = calc_cost_usd(p_in, p_cache, p_out, p_pricing)
                today_cost_usd += step_usd
                today_tokens += p_in + p_cache + p_out
            if conv_had_today:
                today_convs += 1

    result = {
        "todayCostCny": round(today_cost_usd * usd_to_cny, 4),
        "todayTokens": today_tokens,
        "todayConversations": today_convs,
    }
    _TODAY_CACHE["ts"] = now
    _TODAY_CACHE["data"] = result
    return result


def list_recent_conversations(limit: int = 15) -> list[tuple[str, Path, float]]:
    if not BRAIN_DIR.is_dir():
        return []
    found: list[tuple[str, Path, float]] = []
    try:
        for conv_dir in BRAIN_DIR.iterdir():
            if not conv_dir.is_dir():
                continue
            tx = conv_dir / ".system_generated" / "logs" / "transcript.jsonl"
            if tx.is_file():
                try:
                    mtime = tx.stat().st_mtime
                    found.append((conv_dir.name, tx, mtime))
                except Exception:
                    continue
    except Exception:
        return []
    found.sort(key=lambda x: x[2], reverse=True)
    return found[:limit]


def collect_snapshot(conversation_id: str | None = None) -> dict[str, Any]:
    pricing_cfg = load_json_safe(PRICING_PATH, {})
    online_cfg = load_online_pricing()
    maybe_trigger_background_sync(online_cfg)
    usd_to_cny, rate_source = resolve_usd_to_cny(pricing_cfg, online_cfg)
    recent = list_recent_conversations(15)

    conv_list: list[dict[str, Any]] = []
    target_id = (conversation_id or "").strip()
    target_path: Path | None = None

    for cid, tx_path, mtime in recent:
        if not target_id:
            target_id = cid
        if cid == target_id:
            target_path = tx_path
        # Quick title scan from first 3 lines
        title = cid[:8]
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

    today_totals = collect_today_totals(pricing_cfg, online_cfg, usd_to_cny)
    online_meta = {
        "provider": online_cfg.get("provider") or "",
        "count": int(online_cfg.get("count") or 0),
        "syncedAt": int(online_cfg.get("syncedAt") or 0),
        "usdToCny": online_cfg.get("usdToCny"),
        "fxProvider": online_cfg.get("fxProvider") or "",
    }

    if target_path is None:
        return {
            "empty": True,
            "conversations": conv_list,
            "refreshIntervalMs": get_refresh_interval_ms(),
            "onlinePricingMeta": online_meta,
            **today_totals,
            "updatedAt": int(time.time() * 1000),
        }

    entries = read_transcript(target_path)
    state_path = BRAIN_DIR / target_id / "scratch" / ".telemetry_state.json"
    state = load_json_safe(state_path, {})

    planner_steps: list[tuple[int, dict[str, Any]]] = []
    user_turn_indices: list[int] = []
    for idx, item in enumerate(entries):
        t = item.get("type")
        if t == "USER_INPUT" and item.get("source") == "USER_EXPLICIT":
            user_turn_indices.append(idx)
        elif t == "PLANNER_RESPONSE":
            planner_steps.append((idx, item))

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

    for step_seq, (idx, p) in enumerate(planner_steps, start=1):
        p_in = int(p.get("input_tokens") or 0)
        p_cache = int(p.get("cache_read_tokens") or 0)
        p_out = int(p.get("output_tokens") or 0)
        p_model = str(p.get("model") or "unknown")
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

        p_prompt = p_in + p_cache
        recent_steps.append({
            "seq": step_seq,
            "model": p_model,
            "inTok": p_in,
            "cacheTok": p_cache,
            "outTok": p_out,
            "cachePct": round((p_cache / p_prompt * 100.0), 1) if p_prompt > 0 else 0.0,
            "costCny": round(c_usd * usd_to_cny, 4),
            "tierActive": used_tier,
            "hasTools": bool(p.get("tool_calls")),
            "inCurrentTurn": is_current_turn,
            "createdAt": p.get("created_at") or "",
        })

    turns = max(len(user_turn_indices), 1) if entries else 0
    steps = len(planner_steps)
    total_tok = total_in + total_cache + total_out
    turn_tok = turn_in + turn_cache + turn_out

    prompt_total = total_in + total_cache
    session_cache_pct = (total_cache / prompt_total * 100.0) if prompt_total > 0 else 0.0
    turn_prompt = turn_in + turn_cache
    turn_cache_pct = (turn_cache / turn_prompt * 100.0) if turn_prompt > 0 else 0.0

    latest_model = "unknown"
    ctx_used_tok = 0
    latest_prompt_tok = 0
    ctx_window = 1_000_000
    active_pricing = resolve_model_pricing("", pricing_cfg, online_cfg)
    if planner_steps:
        last_p = planner_steps[-1][1]
        latest_model = str(last_p.get("model") or "unknown")
        active_pricing = resolve_model_pricing(latest_model, pricing_cfg, online_cfg)
        ctx_window = int(active_pricing.get("context_window") or 1_000_000)
        latest_prompt_tok = int(last_p.get("input_tokens") or 0) + int(last_p.get("cache_read_tokens") or 0)
        ctx_used_tok = latest_prompt_tok + int(last_p.get("output_tokens") or 0)

    tier_cfg = active_pricing.get("above_200k")
    tier_threshold = int(tier_cfg.get("threshold", 200000)) if isinstance(tier_cfg, dict) else 0
    tier_active = bool(isinstance(tier_cfg, dict) and latest_prompt_tok > tier_threshold)
    eff_in = float(tier_cfg["input_per_m"]) if tier_active and isinstance(tier_cfg, dict) else active_pricing["input_per_m"]
    eff_cache = float(tier_cfg["cache_read_per_m"]) if tier_active and isinstance(tier_cfg, dict) else active_pricing["cache_read_per_m"]
    eff_out = float(tier_cfg["output_per_m"]) if tier_active and isinstance(tier_cfg, dict) else active_pricing["output_per_m"]
    ctx_pct = min(ctx_used_tok / ctx_window * 100.0, 100.0) if ctx_window > 0 else 0.0

    # Determine whether the latest turn is still in progress or already finished.
    # A turn is finished once the latest PLANNER_RESPONSE after the last USER_INPUT
    # has no pending tool_calls and status == DONE.
    turn_finished = False
    last_planner_idx = planner_steps[-1][0] if planner_steps else -1
    last_planner_item = planner_steps[-1][1] if planner_steps else None
    if last_planner_item is not None and last_planner_idx > last_turn_entry_idx:
        if not last_planner_item.get("tool_calls") and last_planner_item.get("status") == "DONE":
            turn_finished = True

    # Latency & token speed from hook state (with transcript fallback)
    turn_start_ts = float(state.get("turn_start_ts") or 0.0)
    turn_end_ts = float(state.get("turn_end_ts") or 0.0)
    turn_model_s = float(state.get("turn_model_s") or 0.0)

    now = time.time()
    is_running = False
    turn_latency_s = 0.0

    if turn_finished:
        # Never use time.time() once the turn is finished so latency freezes cleanly.
        if turn_start_ts > 0 and turn_end_ts >= turn_start_ts:
            turn_latency_s = turn_end_ts - turn_start_ts
        elif last_turn_entry_idx >= 0 and last_planner_item is not None:
            u_ts = parse_iso_ts(entries[last_turn_entry_idx].get("created_at"))
            p_ts = parse_iso_ts(last_planner_item.get("created_at"))
            if u_ts and p_ts and p_ts >= u_ts:
                turn_latency_s = max(p_ts - u_ts, turn_model_s)
            else:
                turn_latency_s = turn_model_s
        else:
            turn_latency_s = turn_model_s
    else:
        # Turn appears active; only tick live if the transcript was touched recently (< 5 min).
        try:
            file_age_s = now - target_path.stat().st_mtime
        except Exception:
            file_age_s = 9999.0
        ref_start = turn_start_ts
        if ref_start <= 0 and last_turn_entry_idx >= 0:
            ref_start = parse_iso_ts(entries[last_turn_entry_idx].get("created_at")) or 0.0
        if ref_start > 0 and file_age_s < 300:
            is_running = True
            turn_latency_s = max(now - ref_start, 0.0)
        elif ref_start > 0 and turn_end_ts >= ref_start:
            turn_latency_s = turn_end_ts - ref_start
        else:
            turn_latency_s = turn_model_s

    turn_out_timed = int(state.get("turn_output_tok") or 0)
    turn_tok_per_s = (turn_out_timed / turn_model_s) if turn_model_s > 0 else 0.0

    total_model_s = float(state.get("total_model_s") or 0.0)
    total_out_timed = int(state.get("total_output_tok_timed") or 0)
    session_tok_per_s = (total_out_timed / total_model_s) if total_model_s > 0 else 0.0

    return {
        "empty": False,
        "conversationId": target_id,
        "title": extract_title(entries, target_id),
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
            "hasTier": isinstance(tier_cfg, dict),
            "tierActive": tier_active,
            "tierThreshold": tier_threshold,
            "tierInputPerM": float(tier_cfg["input_per_m"]) if isinstance(tier_cfg, dict) else None,
            "tierCacheReadPerM": float(tier_cfg["cache_read_per_m"]) if isinstance(tier_cfg, dict) else None,
            "tierOutputPerM": float(tier_cfg["output_per_m"]) if isinstance(tier_cfg, dict) else None,
            "contextWindow": active_pricing["context_window"],
            "source": active_pricing["source"],
            "matchedKey": active_pricing["matchedKey"],
            "suggestedKey": _strip_effort_suffix(_normalize_model_key(latest_model)) or latest_model,
        },
        "onlinePricingMeta": online_meta,
        **today_totals,
        "refreshIntervalMs": get_refresh_interval_ms(),
        "recentSteps": recent_steps[-12:][::-1],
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
            snap = collect_snapshot(args.get("conversationId"))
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
