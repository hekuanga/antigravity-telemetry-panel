"""Model pricing resolution, dynamic prompt-tier cost calculation, and online price/FX synchronization."""

from __future__ import annotations

import concurrent.futures
import json
import re
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

from telemetry.timing import JsonFileCache


OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
LITELLM_PRICES_URL = (
    "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"
)
FX_PRIMARY_URL = "https://open.er-api.com/v6/latest/USD"
FX_FALLBACK_URL = "https://api.frankfurter.app/latest?from=USD&to=CNY"
AUTO_SYNC_INTERVAL_S = 24 * 3600
AUTO_SYNC_DELAY_S = 12.0
AUTO_SYNC_RETRY_COOLDOWN_S = 600.0

DEFAULT_USD_TO_CNY = 7.25
DEFAULT_MODEL_PRICING: dict[str, Any] = {
    "input_per_m": 1.25,
    "cache_read_per_m": 0.125,
    "output_per_m": 10.0,
    "context_window": 1_000_000,
}

_REGION_PREFIX_RE = re.compile(r"^(?:us|eu|apac|au|global|jp|kr|uk|ca)[./]", re.IGNORECASE)
_NON_STANDARD_SUFFIX_RE = re.compile(
    r"(?::(?:free|beta|extended|thinking|nitro|floor|exacto|batch|online)|(?:_|-)flex|(?:_|-)priority|(?:_|-)batches|(?:_|-)ultrafast)$",
    re.IGNORECASE,
)
_ABOVE_K_INPUT_RE = re.compile(r"^input_cost_per_token_above_(\d+)k_tokens$")
_VERSION_DOT_RE = re.compile(r"(?<=\d)\.(?=\d)")
_EFFORT_SUFFIX_RE = re.compile(r"-(low|medium|high|max|minimal|thinking)$")

_OFFICIAL_LT_PROVIDERS = {
    "anthropic", "openai", "gemini", "google", "google_ai_studio",
    "deepseek", "xai", "mistral", "cohere", "groq", "zhipu", "minimax",
}
_OFFICIAL_OR_PROVIDERS = {
    "anthropic", "openai", "google ai studio", "google", "deepseek", "xai", "mistral", "cohere", "minimax",
}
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


def default_fetch_json(url: str, timeout: float = 8.0) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "antigravity-telemetry-panel/2.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def normalize_model_key(name: str) -> str:
    s = (name or "").strip().lower()
    if "/" in s:
        s = s.rsplit("/", 1)[-1]
    if ":" in s:
        s = s.split(":", 1)[0]
    return s


def canonical_version_key(name: str) -> str:
    """Unify dot/dash version separators (e.g. claude-sonnet-4.5 == claude-sonnet-4-5)."""
    return _VERSION_DOT_RE.sub("-", normalize_model_key(name))


def strip_effort_suffix(name: str) -> str:
    return _EFFORT_SUFFIX_RE.sub("", name)


def suggest_model_key(model_name: str) -> str:
    return strip_effort_suffix(normalize_model_key(model_name)) or model_name


def _build_model_index(
    table: dict[str, Any],
) -> tuple[dict[str, tuple[str, dict[str, Any]]], dict[str, tuple[str, dict[str, Any]]]]:
    lower_map: dict[str, tuple[str, dict[str, Any]]] = {}
    canon_map: dict[str, tuple[str, dict[str, Any]]] = {}
    for k, v in table.items():
        if isinstance(v, dict):
            lower_map[k.lower()] = (k, v)
            canon_map[canonical_version_key(k)] = (k, v)
    return lower_map, canon_map


def _build_cfg_model_index(
    cfg: dict[str, Any],
) -> tuple[dict[str, tuple[str, dict[str, Any]]], dict[str, tuple[str, dict[str, Any]]]]:
    models = cfg.get("models") if isinstance(cfg.get("models"), dict) else {}
    return _build_model_index(models)


def _match_from_index(
    model_name: str,
    lower_map: dict[str, tuple[str, dict[str, Any]]],
    canon_map: dict[str, tuple[str, dict[str, Any]]],
) -> tuple[str, dict[str, Any]] | None:
    if not lower_map or not model_name:
        return None
    norm = normalize_model_key(model_name)
    canon = canonical_version_key(model_name)
    stripped = strip_effort_suffix(norm)
    stripped_canon = strip_effort_suffix(canon)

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


def extract_tiers(val: dict[str, Any]) -> list[dict[str, Any]]:
    """Extract sorted dynamic pricing tiers from new `tiers` list or legacy `above_200k` dict."""
    tiers_out: list[dict[str, Any]] = []
    seen_thresholds: set[int] = set()
    base_in = val.get("input_per_m", DEFAULT_MODEL_PRICING["input_per_m"])
    base_cache = val.get("cache_read_per_m", DEFAULT_MODEL_PRICING["cache_read_per_m"])
    base_out = val.get("output_per_m", DEFAULT_MODEL_PRICING["output_per_m"])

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
                in_val = t.get("input_per_m", t.get("inputPerM", base_in))
                c_val = t.get("cache_read_per_m", t.get("cacheReadPerM", base_cache))
                out_val = t.get("output_per_m", t.get("outputPerM", base_out))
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
                    "input_per_m": round(max(0.0, float(legacy.get("input_per_m", base_in))), 4),
                    "cache_read_per_m": round(max(0.0, float(legacy.get("cache_read_per_m", base_cache))), 4),
                    "output_per_m": round(max(0.0, float(legacy.get("output_per_m", base_out))), 4),
                })
        except Exception:
            pass

    tiers_out.sort(key=lambda x: x["threshold"])
    return tiers_out


def select_tier(tiers: list[dict[str, Any]], prompt_tokens: int) -> dict[str, Any] | None:
    """Return the highest threshold tier triggered by `prompt_tokens`, or `None`."""
    matched: dict[str, Any] | None = None
    for t in tiers:
        if prompt_tokens > int(t.get("threshold") or 0):
            matched = t
    return matched


def tiers_to_camel(tiers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "threshold": int(t["threshold"]),
            "inputPerM": float(t["input_per_m"]),
            "cacheReadPerM": float(t["cache_read_per_m"]),
            "outputPerM": float(t["output_per_m"]),
        }
        for t in tiers
    ]


def calc_cost_usd(
    input_tok: int,
    cache_tok: int,
    output_tok: int,
    pricing: dict[str, Any],
) -> tuple[float, int]:
    """Calculate step cost in USD using synced/configured dynamic tiers. Returns `(usd, matched_threshold)`."""
    tiers = pricing.get("tiers") or extract_tiers(pricing)
    matched_tier = select_tier(tiers, input_tok + cache_tok)

    if matched_tier is not None:
        in_p = float(matched_tier.get("input_per_m", pricing.get("input_per_m", DEFAULT_MODEL_PRICING["input_per_m"])))
        cache_p = float(matched_tier.get("cache_read_per_m", pricing.get("cache_read_per_m", DEFAULT_MODEL_PRICING["cache_read_per_m"])))
        out_p = float(matched_tier.get("output_per_m", pricing.get("output_per_m", DEFAULT_MODEL_PRICING["output_per_m"])))
        return (input_tok * in_p + cache_tok * cache_p + output_tok * out_p) / 1_000_000.0, int(matched_tier["threshold"])

    in_p = float(pricing.get("input_per_m", DEFAULT_MODEL_PRICING["input_per_m"]))
    cache_p = float(pricing.get("cache_read_per_m", DEFAULT_MODEL_PRICING["cache_read_per_m"]))
    out_p = float(pricing.get("output_per_m", DEFAULT_MODEL_PRICING["output_per_m"]))
    return (input_tok * in_p + cache_tok * cache_p + output_tok * out_p) / 1_000_000.0, 0


def _infer_tier_cache(t_in: float, base_in: float, base_cache: float) -> float:
    if base_in > 0 and base_cache > 0:
        return round(t_in * (base_cache / base_in), 4)
    return 0.0


def parse_openrouter_tiers(pr: dict[str, Any], base_in: float, base_cache: float, base_out: float) -> list[dict[str, Any]]:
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
            else:
                t_cache = _infer_tier_cache(t_in, base_in, base_cache)
            seen.add(th)
            tiers.append({"threshold": th, "input_per_m": t_in, "cache_read_per_m": t_cache, "output_per_m": t_out})
        except Exception:
            continue
    tiers.sort(key=lambda x: x["threshold"])
    return tiers


def parse_litellm_tiers(val: dict[str, Any], base_in: float, base_cache: float, base_out: float) -> list[dict[str, Any]]:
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
                t_cache = round(max(0.0, float(c_raw)) * 1_000_000, 4) if c_raw is not None else _infer_tier_cache(t_in, base_in, base_cache)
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
            t_cache = round(max(0.0, float(c_raw)) * 1_000_000, 4) if c_raw is not None else _infer_tier_cache(t_in, base_in, base_cache)
            seen.add(th)
            tiers.append({"threshold": th, "input_per_m": t_in, "cache_read_per_m": t_cache, "output_per_m": t_out})
        except Exception:
            continue

    tiers.sort(key=lambda x: x["threshold"])
    return tiers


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
        "tiers": tiers_to_camel(tiers),
    }


def _format_resolved_entry(
    val: dict[str, Any],
    source: str,
    matched_key: str,
    *,
    is_user_override: bool = False,
) -> dict[str, Any]:
    if source == "default":
        pname, pofficial = "", False
    else:
        pname, pofficial = _normalize_saved_provider(val.get("provider_name"), val.get("provider_official"))
    return {
        "input_per_m": float(val.get("input_per_m", DEFAULT_MODEL_PRICING["input_per_m"])),
        "cache_read_per_m": float(val.get("cache_read_per_m", DEFAULT_MODEL_PRICING["cache_read_per_m"])),
        "output_per_m": float(val.get("output_per_m", DEFAULT_MODEL_PRICING["output_per_m"])),
        "context_window": int(val.get("context_window", DEFAULT_MODEL_PRICING["context_window"])),
        "tiers": extract_tiers(val),
        "provider_name": pname,
        "provider_official": pofficial,
        "source": source,
        "matchedKey": matched_key,
        "is_user_override": is_user_override,
    }


def _parse_openrouter_models(payload: Any) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    models: dict[str, dict[str, Any]] = {}
    canon_index: dict[str, str] = {}
    for item in (payload or {}).get("data") or []:
        raw_id = str(item.get("id") or "")
        if _NON_STANDARD_SUFFIX_RE.search(raw_id) or _REGION_PREFIX_RE.match(raw_id):
            continue
        mid = normalize_model_key(raw_id)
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
            ctx = int(item.get("context_length") or DEFAULT_MODEL_PRICING["context_window"])
            entry: dict[str, Any] = {
                "input_per_m": in_m,
                "cache_read_per_m": cache_m,
                "output_per_m": out_m,
                "context_window": max(1000, ctx),
                "or_id": raw_id,
                "provider_name": "OpenRouter",
                "provider_official": False,
            }
            tiers = parse_openrouter_tiers(pr, in_m, cache_m, out_m)
            if tiers:
                entry["tiers"] = tiers
            models[mid] = entry
            canon_index.setdefault(canonical_version_key(mid), mid)
        except Exception:
            continue
    return models, canon_index


def _merge_litellm_models(
    raw_lt: dict[str, Any],
    models: dict[str, dict[str, Any]],
    canon_index: dict[str, str],
) -> int:
    added = 0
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
        mid = normalize_model_key(str(raw_k))
        if not mid:
            continue
        try:
            in_m = round(max(0.0, float(in_tok)) * 1_000_000, 4)
            out_m = round(max(0.0, float(out_tok)) * 1_000_000, 4)
            c_raw = val.get("cache_read_input_token_cost")
            cache_m = round(max(0.0, float(c_raw)) * 1_000_000, 4) if c_raw is not None else 0.0
            ctx = int(val.get("max_input_tokens") or val.get("max_tokens") or DEFAULT_MODEL_PRICING["context_window"])
            lt_prov = str(val.get("litellm_provider") or "").strip()
            is_official_lt = lt_prov.lower() in _OFFICIAL_LT_PROVIDERS
            tiers = parse_litellm_tiers(val, in_m, cache_m, out_m)

            canon = canonical_version_key(mid)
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
                added += 1
        except Exception:
            continue
    return added


class PricingCatalog:
    """Thread-safe model pricing catalog encapsulating user overrides, built-in defaults, online cache, FX rates, and sync."""

    def __init__(
        self,
        pricing_path: Path | str,
        online_path: Path | str,
        *,
        user_pricing_path: Path | str | None = None,
        auto_sync_interval_s: float = AUTO_SYNC_INTERVAL_S,
        auto_sync_delay_s: float = AUTO_SYNC_DELAY_S,
        auto_sync_retry_cooldown_s: float = AUTO_SYNC_RETRY_COOLDOWN_S,
        fetcher: Callable[[str, float], Any] | None = None,
    ) -> None:
        self._auto_sync_interval_s = float(auto_sync_interval_s)
        self._auto_sync_delay_s = float(auto_sync_delay_s)
        self._auto_sync_retry_cooldown_s = float(auto_sync_retry_cooldown_s)
        self._fetcher = fetcher if fetcher is not None else default_fetch_json

        self._lock = threading.RLock()
        self._auto_sync_lock = threading.Lock()
        self._sync_exec_lock = threading.Lock()
        self._auto_sync_in_flight = False
        self._auto_sync_last_attempt_ts = 0.0

        base_path = Path(pricing_path)
        self._local_cache = JsonFileCache(base_path, _build_cfg_model_index)
        if user_pricing_path is not None and Path(user_pricing_path) != base_path:
            self._has_separate_user_file = True
            self._user_cache = JsonFileCache(user_pricing_path, _build_cfg_model_index)
        else:
            self._has_separate_user_file = False
            self._user_cache = self._local_cache
        self._online_cache = JsonFileCache(online_path, _build_cfg_model_index)
        self._resolved_cache: dict[tuple[Any, Any, str], dict[str, Any]] = {}
        self._resolved_sig: tuple[Any, Any] | None = None

    def signatures(self) -> tuple[Any, tuple[int, int, int]]:
        """Return `(pricing_sig, online_sig)` so callers can key downstream caches cleanly."""
        if self._has_separate_user_file:
            return (self._user_cache.signature(), self._local_cache.signature()), self._online_cache.signature()
        return self._local_cache.signature(), self._online_cache.signature()

    def resolve(self, model_name: str) -> dict[str, Any]:
        """Resolve pricing with priority: user override -> online (or single-file local) -> built-in -> default."""
        with self._lock:
            builtin_cfg, b_sig, builtin_idx = self._local_cache.load()
            if self._has_separate_user_file:
                _, u_sig, user_idx = self._user_cache.load()
                p_sig: Any = (u_sig, b_sig)
            else:
                user_idx = builtin_idx
                p_sig = b_sig
            _, o_sig, online_idx = self._online_cache.load()
            pair_sig = (p_sig, o_sig)
            if self._resolved_sig != pair_sig:
                self._resolved_cache.clear()
                self._resolved_sig = pair_sig
            cache_key = (p_sig, o_sig, model_name)
            cached = self._resolved_cache.get(cache_key)
            if cached is not None:
                return cached

        if self._has_separate_user_file:
            hit = _match_from_index(model_name, user_idx[0], user_idx[1])
            if hit:
                res = _format_resolved_entry(hit[1], "local", hit[0], is_user_override=True)
            else:
                hit = _match_from_index(model_name, online_idx[0], online_idx[1])
                if hit:
                    res = _format_resolved_entry(hit[1], "online", hit[0], is_user_override=False)
                else:
                    hit = _match_from_index(model_name, builtin_idx[0], builtin_idx[1])
                    if hit:
                        res = _format_resolved_entry(hit[1], "builtin", hit[0], is_user_override=False)
                    else:
                        default = builtin_cfg.get("default") or {}
                        res = _format_resolved_entry(default, "default", "default", is_user_override=False)
        else:
            hit = _match_from_index(model_name, builtin_idx[0], builtin_idx[1])
            if hit:
                res = _format_resolved_entry(hit[1], "local", hit[0], is_user_override=True)
            else:
                hit = _match_from_index(model_name, online_idx[0], online_idx[1])
                if hit:
                    res = _format_resolved_entry(hit[1], "online", hit[0], is_user_override=False)
                else:
                    default = builtin_cfg.get("default") or {}
                    res = _format_resolved_entry(default, "default", "default", is_user_override=False)

        with self._lock:
            if self._resolved_sig == pair_sig:
                self._resolved_cache[cache_key] = res
        return res

    def resolve_usd_to_cny(self) -> tuple[float, str]:
        """Priority: explicit user custom rate -> synced online rate -> built-in fallback -> 7.25."""
        user_cfg, _, _ = self._user_cache.load()
        builtin_cfg, _, _ = self._local_cache.load()
        online_cfg, _, _ = self._online_cache.load()

        if user_cfg.get("usd_to_cny_custom"):
            try:
                r = float(user_cfg.get("usd_to_cny") or DEFAULT_USD_TO_CNY)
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
            fallback_r = float(builtin_cfg.get("usd_to_cny") or DEFAULT_USD_TO_CNY)
            if 0.1 <= fallback_r <= 1000:
                return round(fallback_r, 4), "default"
        except Exception:
            pass
        return DEFAULT_USD_TO_CNY, "default"

    def list_user_overrides(self) -> list[dict[str, Any]]:
        """List all model entries currently saved in the user override file."""
        cfg, _, _ = self._user_cache.load()
        models = cfg.get("models") if isinstance(cfg.get("models"), dict) else {}
        out: list[dict[str, Any]] = []
        for k in sorted(models.keys(), key=lambda x: str(x).lower()):
            val = models.get(k)
            if not isinstance(val, dict):
                continue
            entry = _format_resolved_entry(val, "local", str(k), is_user_override=True)
            out.append({
                "modelKey": str(k),
                "inputPerM": entry["input_per_m"],
                "cacheReadPerM": entry["cache_read_per_m"],
                "outputPerM": entry["output_per_m"],
                "contextWindow": entry["context_window"],
                "providerName": entry["provider_name"],
                "providerOfficial": entry["provider_official"],
                "tiers": tiers_to_camel(entry["tiers"]),
            })
        return out

    def online_meta(self) -> dict[str, Any]:
        online_cfg, _, _ = self._online_cache.load()
        return {
            "provider": online_cfg.get("provider") or "",
            "count": int(online_cfg.get("count") or 0),
            "syncedAt": int(online_cfg.get("syncedAt") or 0),
            "usdToCny": online_cfg.get("usdToCny"),
            "fxProvider": online_cfg.get("fxProvider") or "",
        }

    def build_active_pricing_payload(
        self,
        latest_model: str,
        latest_prompt_tok: int,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """Return `(raw_active_pricing, camel_case_payload)` for the active model and prompt size."""
        active = self.resolve(latest_model if latest_model and latest_model != "unknown" else "")
        tiers_list = active.get("tiers") or []
        active_tier = select_tier(tiers_list, latest_prompt_tok)
        eff_in = float(active_tier["input_per_m"]) if active_tier is not None else active["input_per_m"]
        eff_cache = float(active_tier["cache_read_per_m"]) if active_tier is not None else active["cache_read_per_m"]
        eff_out = float(active_tier["output_per_m"]) if active_tier is not None else active["output_per_m"]
        payload = {
            "inputPerM": eff_in,
            "cacheReadPerM": eff_cache,
            "outputPerM": eff_out,
            "baseInputPerM": active["input_per_m"],
            "baseCacheReadPerM": active["cache_read_per_m"],
            "baseOutputPerM": active["output_per_m"],
            "hasTier": bool(tiers_list),
            "tierActive": active_tier is not None,
            "tierThreshold": int(active_tier["threshold"]) if active_tier is not None else 0,
            "tiers": tiers_to_camel(tiers_list),
            "providerName": active.get("provider_name") or "",
            "providerOfficial": bool(active.get("provider_official")),
            "contextWindow": active["context_window"],
            "source": active["source"],
            "isUserOverride": bool(active.get("is_user_override")),
            "matchedKey": active["matchedKey"],
            "suggestedKey": suggest_model_key(latest_model),
        }
        return active, payload

    def save_override(self, args: dict[str, Any]) -> dict[str, Any]:
        """Persist custom FX rate and/or per-model pricing override to user override file under lock."""
        model_key = str(args.get("modelKey") or "").strip()

        def _apply(cfg: dict[str, Any]) -> None:
            if not isinstance(cfg.get("models"), dict):
                cfg["models"] = {}

            if "usdToCny" in args and args["usdToCny"] is not None:
                is_custom = bool(args.get("customRate", True))
                if is_custom:
                    rate = float(args["usdToCny"])
                    if 0.1 <= rate <= 1000:
                        cfg["usd_to_cny"] = round(rate, 4)
                        cfg["usd_to_cny_custom"] = True
                else:
                    if self._has_separate_user_file:
                        cfg.pop("usd_to_cny_custom", None)
                        cfg.pop("usd_to_cny", None)
                    else:
                        rate = float(args["usdToCny"])
                        if 0.1 <= rate <= 1000:
                            cfg["usd_to_cny"] = round(rate, 4)
                        cfg["usd_to_cny_custom"] = False

            if model_key:
                existing = cfg["models"].get(model_key) if isinstance(cfg["models"].get(model_key), dict) else {}
                in_m = max(0.0, float(args.get("inputPerM", existing.get("input_per_m", DEFAULT_MODEL_PRICING["input_per_m"]))))
                cache_m = max(0.0, float(args.get("cacheReadPerM", existing.get("cache_read_per_m", DEFAULT_MODEL_PRICING["cache_read_per_m"]))))
                out_m = max(0.0, float(args.get("outputPerM", existing.get("output_per_m", DEFAULT_MODEL_PRICING["output_per_m"]))))
                ctx_win = int(args.get("contextWindow") or existing.get("context_window") or DEFAULT_MODEL_PRICING["context_window"])
                entry: dict[str, Any] = {
                    "input_per_m": round(in_m, 4),
                    "cache_read_per_m": round(cache_m, 4),
                    "output_per_m": round(out_m, 4),
                    "context_window": max(1000, ctx_win),
                }
                provider_name = str(
                    args.get("providerName") if args.get("providerName") is not None else existing.get("provider_name") or ""
                ).strip()
                if provider_name:
                    entry["provider_name"] = provider_name
                if "providerOfficial" in args:
                    entry["provider_official"] = bool(args["providerOfficial"])
                elif "provider_official" in existing:
                    entry["provider_official"] = bool(existing.get("provider_official"))

                raw_tiers = args.get("tiers")
                if isinstance(raw_tiers, list):
                    parsed_tiers = extract_tiers({
                        "tiers": raw_tiers,
                        "input_per_m": in_m,
                        "cache_read_per_m": cache_m,
                        "output_per_m": out_m,
                    })
                    if parsed_tiers:
                        entry["tiers"] = parsed_tiers
                else:
                    existing_tiers = extract_tiers(existing)
                    if existing_tiers:
                        entry["tiers"] = existing_tiers
                cfg["models"][model_key] = entry

        with self._lock:
            self._user_cache.mutate(_apply)
            self._resolved_cache.clear()
        saved_rate, _ = self.resolve_usd_to_cny()
        return {"ok": True, "modelKey": model_key, "usdToCny": saved_rate}

    def delete_override(self, model_key: str) -> dict[str, Any]:
        """Remove a saved model override from the user pricing file so it falls back to online/built-in pricing."""
        target = (model_key or "").strip()
        if not target:
            return {"ok": False, "deleted": False, "modelKey": ""}

        def _remove(cfg: dict[str, Any]) -> bool:
            models = cfg.get("models")
            if not isinstance(models, dict):
                return False
            if target in models:
                del models[target]
                return True
            lower = target.lower()
            for existing_key in list(models.keys()):
                if str(existing_key).lower() == lower:
                    del models[existing_key]
                    return True
            return False

        with self._lock:
            deleted = bool(self._user_cache.mutate(_remove))
            self._resolved_cache.clear()
        return {"ok": True, "deleted": deleted, "modelKey": target}

    def reset_custom_rate(self) -> dict[str, Any]:
        """Clear manual FX override so 24h auto-synced online FX rate takes effect again."""
        def _clear(cfg: dict[str, Any]) -> None:
            cfg.pop("usd_to_cny_custom", None)
            if self._has_separate_user_file:
                cfg.pop("usd_to_cny", None)

        with self._lock:
            self._user_cache.mutate(_clear)
            self._resolved_cache.clear()
        rate, src = self.resolve_usd_to_cny()
        return {"ok": True, "usdToCny": rate, "rateSource": src}

    def fetch_usd_to_cny(self) -> tuple[float | None, str]:
        for url, label in ((FX_PRIMARY_URL, "open.er-api"), (FX_FALLBACK_URL, "frankfurter")):
            try:
                data = self._fetcher(url, 6.0)
                rate = float(((data or {}).get("rates") or {}).get("CNY") or 0)
                if 0.1 <= rate <= 1000:
                    return round(rate, 4), label
            except Exception:
                continue
        return None, ""

    def _collect_model_providers(
        self,
        model_query: str,
        matched_key: str,
        matched_val: dict[str, Any],
        lt_payload: dict[str, Any] | None,
    ) -> list[dict[str, Any]]:
        """Gather available provider options for a model, prioritizing official direct providers."""
        providers: list[dict[str, Any]] = []
        seen_sigs: set[tuple[str, float, float, float]] = set()
        or_slug = str(matched_val.get("or_id") or "")
        fallback_ctx = int(matched_val.get("context_window") or DEFAULT_MODEL_PRICING["context_window"])

        if or_slug:
            try:
                ep_url = f"{OPENROUTER_MODELS_URL}/{urllib.parse.quote(or_slug, safe='/')}/endpoints"
                ep_payload = self._fetcher(ep_url, 6.0)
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
                    label = _clean_provider_name(pname, tag) + (f" [{tag_tail}]" if is_spec else "")
                    ctx_w = int(ep.get("context_length") or fallback_ctx)
                    tiers = parse_openrouter_tiers(pr, in_m, cache_m, out_m)
                    if not tiers and matched_val.get("tiers"):
                        tiers = list(matched_val.get("tiers") or [])
                    sig = (label, in_m, cache_m, out_m)
                    if sig not in seen_sigs:
                        seen_sigs.add(sig)
                        providers.append(
                            _serialize_provider_option(f"or:{tag or pname}", label, is_off, in_m, cache_m, out_m, ctx_w, tiers)
                        )
            except Exception:
                pass

        if isinstance(lt_payload, dict):
            q_canon = strip_effort_suffix(canonical_version_key(matched_key or model_query))
            for raw_k, val in lt_payload.items():
                if not isinstance(val, dict) or _REGION_PREFIX_RE.match(str(raw_k)):
                    continue
                if canonical_version_key(str(raw_k)) != q_canon:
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
                ctx_w = int(val.get("max_input_tokens") or val.get("max_tokens") or fallback_ctx)
                tiers = parse_litellm_tiers(val, in_m, cache_m, out_m)
                if not tiers and matched_val.get("tiers") and abs(in_m - float(matched_val.get("input_per_m") or 0)) < 1e-6:
                    tiers = list(matched_val.get("tiers") or [])
                sig = (label, in_m, cache_m, out_m)
                if sig not in seen_sigs:
                    seen_sigs.add(sig)
                    providers.append(
                        _serialize_provider_option(f"lt:{raw_k}", label, is_off, in_m, cache_m, out_m, ctx_w, tiers)
                    )

        if not providers:
            providers.append(
                _serialize_provider_option(
                    "cached:default",
                    str(matched_val.get("provider_name") or "在线参考价"),
                    False,
                    float(matched_val.get("input_per_m", DEFAULT_MODEL_PRICING["input_per_m"])),
                    float(matched_val.get("cache_read_per_m", 0.0)),
                    float(matched_val.get("output_per_m", DEFAULT_MODEL_PRICING["output_per_m"])),
                    fallback_ctx,
                    list(matched_val.get("tiers") or []),
                )
            )

        def _sort_key(opt: dict[str, Any]) -> tuple[int, int, str]:
            lbl = str(opt.get("label") or "").lower()
            is_spec = 1 if any(x in lbl for x in ("[flex]", "[priority]", "[batch]")) else 0
            return (0 if opt.get("isOfficial") else 1, is_spec, lbl)

        providers.sort(key=_sort_key)
        return providers

    def sync_catalog(self) -> tuple[dict[str, Any], dict[str, Any] | None]:
        """Synchronize FX rate + public pricing catalog concurrently and persist atomically."""
        models: dict[str, dict[str, Any]] = {}
        canon_index: dict[str, str] = {}
        provider = ""
        errors: list[str] = []

        def _fetch_openrouter() -> tuple[Any, Exception | None]:
            try:
                return self._fetcher(OPENROUTER_MODELS_URL, 8.0), None
            except Exception as exc:
                return None, exc

        def _fetch_litellm() -> tuple[Any, Exception | None]:
            try:
                return self._fetcher(LITELLM_PRICES_URL, 8.0), None
            except Exception as exc:
                return None, exc

        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            fx_fut = pool.submit(self.fetch_usd_to_cny)
            or_fut = pool.submit(_fetch_openrouter)
            lt_fut = pool.submit(_fetch_litellm)

            fx_rate, fx_provider = fx_fut.result()
            or_payload, or_err = or_fut.result()
            lt_raw, lt_err = lt_fut.result()

        if or_err is not None:
            errors.append(f"OpenRouter: {or_err}")
        elif or_payload is not None:
            models, canon_index = _parse_openrouter_models(or_payload)
            if models:
                provider = "OpenRouter"

        lt_payload: dict[str, Any] | None = None
        if lt_err is not None:
            if not models:
                errors.append(f"LiteLLM: {lt_err}")
        elif isinstance(lt_raw, dict):
            lt_payload = lt_raw
            added_from_litellm = _merge_litellm_models(lt_raw, models, canon_index)
            if not provider and models:
                provider = "LiteLLM"
            elif provider and added_from_litellm > 0:
                provider = f"{provider}+LiteLLM"

        if not models and fx_rate is None:
            return {"ok": False, "error": "; ".join(errors) or "无法拉取在线价格与汇率"}, None

        with self._sync_exec_lock:
            existing_online, _, _ = self._online_cache.load()
            final_models = models if models else (existing_online.get("models") or {})
            final_fx = fx_rate if fx_rate is not None else existing_online.get("usdToCny")
            final_fx_provider = fx_provider or existing_online.get("fxProvider") or ""
            final_provider = provider or existing_online.get("provider") or ""
            synced_at = int(time.time() * 1000)

            self._online_cache.save({
                "provider": final_provider,
                "syncedAt": synced_at,
                "count": len(final_models),
                "usdToCny": final_fx,
                "fxProvider": final_fx_provider,
                "models": final_models,
            })
            with self._lock:
                self._resolved_cache.clear()

        return {
            "ok": True,
            "provider": final_provider,
            "count": len(final_models),
            "usdToCny": final_fx,
            "fxProvider": final_fx_provider,
            "syncedAt": synced_at,
        }, lt_payload

    def lookup_providers(
        self,
        model_query: str,
        lt_payload: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        """Match `model_query` against cached online catalog and return serialized provider options."""
        if not model_query:
            return None
        online_cfg, _, _ = self._online_cache.load()
        final_models = online_cfg.get("models") if isinstance(online_cfg.get("models"), dict) else {}
        if not final_models:
            return None
        hit = _match_from_map(model_query, final_models)
        if not hit:
            return None
        mk, mv = hit
        providers_list = self._collect_model_providers(model_query, mk, mv, lt_payload)
        default_prov = providers_list[0]
        return {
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

    def sync_online(self, model_query: str = "") -> dict[str, Any]:
        """Fetch public API pricing + FX rate, cache atomically, and optionally resolve provider choices."""
        summary, lt_payload = self.sync_catalog()
        if not summary.get("ok"):
            return summary
        return {
            **summary,
            "matchedModel": self.lookup_providers(model_query, lt_payload=lt_payload),
            "queriedModel": model_query,
        }

    def maybe_trigger_background_sync(self) -> None:
        """Schedule delayed background sync of online FX/prices once per 24h, retrying after cooldown on failure."""
        online_cfg, _, _ = self._online_cache.load()
        synced_at_ms = int((online_cfg or {}).get("syncedAt") or 0)
        has_fx = float((online_cfg or {}).get("usdToCny") or 0) > 0
        now = time.time()
        if synced_at_ms > 0 and has_fx and (now - synced_at_ms / 1000.0) < self._auto_sync_interval_s:
            return
        with self._auto_sync_lock:
            if self._auto_sync_in_flight:
                return
            if (
                self._auto_sync_last_attempt_ts > 0
                and (now - self._auto_sync_last_attempt_ts) < self._auto_sync_retry_cooldown_s
            ):
                return
            self._auto_sync_in_flight = True
            self._auto_sync_last_attempt_ts = now

        def _worker() -> None:
            try:
                latest, _, _ = self._online_cache.load()
                s_ms = int((latest or {}).get("syncedAt") or 0)
                s_fx = float((latest or {}).get("usdToCny") or 0) > 0
                if s_ms > 0 and s_fx and (time.time() - s_ms / 1000.0) < self._auto_sync_interval_s:
                    return
                self.sync_catalog()
            except Exception:
                pass
            finally:
                with self._auto_sync_lock:
                    self._auto_sync_in_flight = False
                    self._auto_sync_last_attempt_ts = time.time()

        timer = threading.Timer(self._auto_sync_delay_s, _worker)
        timer.daemon = True
        timer.start()
