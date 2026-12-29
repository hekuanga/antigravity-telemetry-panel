"""Shared JSON I/O, ISO timestamp parsing, transcript cache, hook state, and turn timing engine."""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any, Callable


_ISO_SUBSEC_RE = re.compile(r"(\.\d{6})\d+")
_TRANSCRIPT_LOCK = threading.Lock()
# Cache entry: (mtime_ns, size, byte_offset, head_bytes, tail_bytes, entries)
_TRANSCRIPT_CACHE: dict[str, tuple[int, int, int, bytes, bytes, list[dict[str, Any]]]] = {}
_MAX_TRANSCRIPT_CACHE = 8
_HEAD_FINGERPRINT_LEN = 64
_TAIL_FINGERPRINT_LEN = 16


def file_sig(path: Path | str, rev: int = 0) -> tuple[int, int, int]:
    """Return `(mtime_ns, size, rev)` signature for cache invalidation."""
    try:
        st = Path(path).stat()
        return (int(st.st_mtime_ns), int(st.st_size), rev)
    except Exception:
        return (0, 0, rev)


def load_json_safe(path: Path | str, default: Any) -> Any:
    """Read and decode a JSON file, returning `default` on missing or invalid input."""
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default


def save_json_safe(path: Path | str, data: Any) -> None:
    """Persist JSON atomically via same-directory temp file and `os.replace`."""
    target = Path(path)
    tmp_path: Path | None = None
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(data, ensure_ascii=False, indent=2)
        tmp_path = target.with_name(f".{target.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        tmp_path.write_text(payload, encoding="utf-8")
        os.replace(tmp_path, target)
    except Exception:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass


class JsonFileCache:
    """Thread-safe stat-signature + monotonic revision cache for a JSON dict file."""

    def __init__(
        self,
        path: Path | str,
        build_derived: Callable[[dict[str, Any]], Any] | None = None,
    ) -> None:
        self._path = Path(path)
        self._lock = threading.RLock()
        self._rev = 0
        self._sig: tuple[int, int, int] | None = None
        self._data: dict[str, Any] = {}
        self._build_derived = build_derived
        self._derived: Any = build_derived({}) if build_derived else None

    @property
    def path(self) -> Path:
        return self._path

    def load(self) -> tuple[dict[str, Any], tuple[int, int, int], Any]:
        with self._lock:
            sig = file_sig(self._path, self._rev)
            if sig[0] == 0:
                if self._sig != sig:
                    self._sig = sig
                    self._data = {}
                    self._derived = self._build_derived({}) if self._build_derived else None
                return {}, sig, self._derived
            if self._sig == sig:
                return self._data, sig, self._derived
            raw = load_json_safe(self._path, {})
            data = raw if isinstance(raw, dict) else {}
            self._sig = sig
            self._data = data
            self._derived = self._build_derived(data) if self._build_derived else None
            return data, sig, self._derived

    def signature(self) -> tuple[int, int, int]:
        _, sig, _ = self.load()
        return sig

    def save(self, data: dict[str, Any]) -> tuple[int, int, int]:
        with self._lock:
            save_json_safe(self._path, data)
            self._rev += 1
            sig = file_sig(self._path, self._rev)
            self._sig = sig
            self._data = dict(data)
            self._derived = self._build_derived(self._data) if self._build_derived else None
            return sig

    def mutate(self, mutator: Callable[[dict[str, Any]], Any]) -> Any:
        """Atomically read current disk JSON, run `mutator(cfg)`, persist, and return mutator result."""
        with self._lock:
            raw = load_json_safe(self._path, {})
            cfg = dict(raw) if isinstance(raw, dict) else {}
            res = mutator(cfg)
            self.save(cfg)
            return res


def parse_iso_ts(value: str | None) -> float | None:
    """Parse ISO-8601 timestamps (with trailing `Z` and >6 fractional digits) to Unix epoch seconds."""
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


def get_cached_transcript(path: Path | str, mtime_ns: int, size: int) -> list[dict[str, Any]] | None:
    """Return cached parsed transcript entries if `(mtime_ns, size)` matches."""
    key = str(path)
    with _TRANSCRIPT_LOCK:
        cached = _TRANSCRIPT_CACHE.get(key)
        if cached is not None and cached[0] == mtime_ns and cached[1] == size:
            return cached[5]
    return None


def _parse_jsonl_bytes(raw_bytes: bytes) -> tuple[list[dict[str, Any]], int]:
    """Parse JSONL lines from raw UTF-8 bytes and return `(entries, safe_incremental_offset)`."""
    loads = json.loads
    entries: list[dict[str, Any]] = []
    consumed = 0
    pos = 0
    total = len(raw_bytes)
    has_unterminated_entry = False
    while pos < total:
        nl = raw_bytes.find(b"\n", pos)
        if nl == -1:
            tail = raw_bytes[pos:].strip()
            if tail:
                try:
                    entries.append(loads(tail.decode("utf-8", errors="replace")))
                    has_unterminated_entry = True
                except Exception:
                    pass
            break
        line_bytes = raw_bytes[pos:nl].strip()
        pos = nl + 1
        consumed = pos
        if not line_bytes:
            continue
        try:
            entries.append(loads(line_bytes.decode("utf-8", errors="replace")))
        except Exception:
            continue
    return entries, (0 if has_unterminated_entry else consumed)


def read_transcript(path: Path | str, *, cache: bool = True) -> list[dict[str, Any]]:
    """Read a JSONL transcript file safely, with incremental append-only LRU caching."""
    target = Path(path)
    try:
        st = target.stat()
    except Exception:
        return []
    key = str(target)
    mtime_ns = int(st.st_mtime_ns)
    size = int(st.st_size)

    prev_cached: tuple[int, int, int, bytes, bytes, list[dict[str, Any]]] | None = None
    if cache:
        with _TRANSCRIPT_LOCK:
            cached = _TRANSCRIPT_CACHE.get(key)
            if cached is not None:
                if cached[0] == mtime_ns and cached[1] == size:
                    _TRANSCRIPT_CACHE.pop(key, None)
                    _TRANSCRIPT_CACHE[key] = cached
                    return cached[5]
                prev_cached = cached

    out: list[dict[str, Any]] | None = None
    new_offset = 0
    head_bytes = b""
    tail_bytes = b""

    # Fast incremental path when file only grew and prefix/tail fingerprints still match.
    if (
        cache
        and prev_cached is not None
        and prev_cached[2] > 0
        and size > prev_cached[1]
        and size >= prev_cached[2]
    ):
        prev_offset = prev_cached[2]
        prev_head = prev_cached[3]
        prev_tail = prev_cached[4]
        try:
            with target.open("rb") as fp:
                cur_head = fp.read(len(prev_head))
                tail_start = max(0, prev_offset - len(prev_tail))
                fp.seek(tail_start)
                cur_tail = fp.read(prev_offset - tail_start)
                if cur_head == prev_head and cur_tail == prev_tail:
                    delta_raw = fp.read()
                    delta_entries, delta_consumed = _parse_jsonl_bytes(delta_raw)
                    out = prev_cached[5] + delta_entries
                    new_offset = prev_offset + delta_consumed
                    head_bytes = prev_head
                    if new_offset > 0:
                        t_start = max(0, new_offset - _TAIL_FINGERPRINT_LEN)
                        fp.seek(t_start)
                        tail_bytes = fp.read(new_offset - t_start)
        except Exception:
            out = None

    if out is None:
        try:
            raw_all = target.read_bytes()
        except Exception:
            return []
        out, new_offset = _parse_jsonl_bytes(raw_all)
        head_bytes = raw_all[:_HEAD_FINGERPRINT_LEN]
        if new_offset > 0:
            t_start = max(0, new_offset - _TAIL_FINGERPRINT_LEN)
            tail_bytes = raw_all[t_start:new_offset]

    if cache:
        with _TRANSCRIPT_LOCK:
            if key in _TRANSCRIPT_CACHE:
                _TRANSCRIPT_CACHE.pop(key, None)
            elif len(_TRANSCRIPT_CACHE) >= _MAX_TRANSCRIPT_CACHE:
                oldest = next(iter(_TRANSCRIPT_CACHE))
                _TRANSCRIPT_CACHE.pop(oldest, None)
            _TRANSCRIPT_CACHE[key] = (mtime_ns, size, new_offset, head_bytes, tail_bytes, out)
    return out


def get_state_path(artifact_dir: str, conv_id: str, fallback_dir: Path | None = None) -> Path:
    """Resolve `.telemetry_state.json` under the conversation scratch folder (or fallback directory)."""
    if artifact_dir:
        return Path(artifact_dir) / "scratch" / ".telemetry_state.json"
    base = fallback_dir if fallback_dir is not None else Path.cwd()
    return base / f".state_{conv_id or 'default'}.json"


def _iter_lines_reverse(target: Path, chunk_size: int = 65536):
    """Yield non-empty raw JSONL lines in reverse order by reading chunks backwards from EOF."""
    try:
        with target.open("rb") as fp:
            fp.seek(0, os.SEEK_END)
            pos = fp.tell()
            carry = b""
            while pos > 0:
                read_size = min(chunk_size, pos)
                pos -= read_size
                fp.seek(pos)
                data = fp.read(read_size) + carry
                parts = data.split(b"\n")
                if pos > 0:
                    carry = parts[0]
                    lines = parts[1:]
                else:
                    carry = b""
                    lines = parts
                for raw in reversed(lines):
                    stripped = raw.strip()
                    if stripped:
                        yield stripped
    except Exception:
        return


def _parse_json_line_bytes(raw: bytes) -> dict[str, Any] | None:
    try:
        obj = json.loads(raw.decode("utf-8", errors="replace"))
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def _find_last_planner_for_hook(
    transcript_path: Path | str,
) -> tuple[dict[str, Any], dict[str, Any] | None, int] | None:
    """Locate the latest PLANNER_RESPONSE and its immediate successor without parsing the full transcript."""
    target = Path(transcript_path)
    next_raw: bytes | None = None
    for raw in _iter_lines_reverse(target):
        if b"PLANNER_RESPONSE" in raw:
            obj = _parse_json_line_bytes(raw)
            if obj is not None and obj.get("type") == "PLANNER_RESPONSE":
                next_entry = _parse_json_line_bytes(next_raw) if next_raw is not None else None
                if obj.get("step_index") is not None:
                    return obj, next_entry, 0
                entries = read_transcript(target, cache=False)
                planner_steps = [
                    (idx, item) for idx, item in enumerate(entries) if item.get("type") == "PLANNER_RESPONSE"
                ]
                if not planner_steps:
                    return None
                last_idx, last_planner = planner_steps[-1]
                succ = entries[last_idx + 1] if last_idx + 1 < len(entries) else None
                return last_planner, succ, last_idx
        next_raw = raw
    return None


def get_last_user_step_info(transcript_path: Path | str) -> tuple[int | None, float | None]:
    """Return `(step_index, created_at_ts)` for the latest explicit user input entry."""
    for raw in _iter_lines_reverse(Path(transcript_path)):
        if b"USER_EXPLICIT" not in raw:
            continue
        item = _parse_json_line_bytes(raw)
        if item is not None and item.get("type") == "USER_INPUT" and item.get("source") == "USER_EXPLICIT":
            idx = item.get("step_index")
            ts = parse_iso_ts(item.get("created_at"))
            return (int(idx) if idx is not None else None), ts
    return None, None


def handle_pre_invocation(
    payload: dict[str, Any],
    *,
    fallback_dir: Path | None = None,
    active_conv_path: Path | str | None = None,
    now: float | None = None,
) -> dict[str, Any]:
    """Update `.telemetry_state.json` on `PreInvocation`, starting a turn only on new `USER_EXPLICIT` steps."""
    ts_now = time.time() if now is None else float(now)
    conv_id = str(payload.get("conversationId") or "default")
    artifact_dir = str(payload.get("artifactDirectoryPath") or "")
    transcript_path = str(payload.get("transcriptPath") or "")
    inv_num = int(payload.get("invocationNum") or 0)
    state_path = get_state_path(artifact_dir, conv_id, fallback_dir=fallback_dir)

    state = load_json_safe(state_path, {})
    last_user_idx, last_user_ts = get_last_user_step_info(transcript_path)

    # Reset turn metrics only when a new explicit USER_INPUT starts (not on background-task/subagent wakeups).
    is_new_user_turn = (
        last_user_idx is not None and state.get("last_user_step_idx") != last_user_idx
    ) or ("turn_start_ts" not in state)

    if is_new_user_turn:
        state["last_user_step_idx"] = last_user_idx
        state["turn_start_ts"] = last_user_ts if (last_user_ts and last_user_ts <= ts_now) else ts_now
        state["turn_model_s"] = 0.0
        state["turn_output_tok"] = 0
        state.pop("turn_end_ts", None)
    elif inv_num == 0:
        # Continuing the same user turn after a background task or subagent wakeup
        state.pop("turn_end_ts", None)

    state["inv_start_ts"] = ts_now
    state["last_inv_num"] = inv_num
    state["in_flight"] = True
    state["last_hook_ts"] = ts_now
    save_json_safe(state_path, state)

    # Broadcast instant user-active conversation marker for auto-follow (only for explicit user turns, never subagents).
    if active_conv_path is not None and conv_id and conv_id != "default" and last_user_idx is not None and is_new_user_turn:
        user_ts = last_user_ts if (last_user_ts and last_user_ts <= ts_now) else ts_now
        save_json_safe(
            active_conv_path,
            {
                "conversationId": conv_id,
                "userStepIdx": last_user_idx,
                "userTs": max(user_ts, ts_now),
                "updatedAt": ts_now,
            },
        )
    return {}


def handle_post_invocation(
    payload: dict[str, Any],
    *,
    fallback_dir: Path | None = None,
    now: float | None = None,
) -> dict[str, Any]:
    """Attribute model latency and output tokens on `PostInvocation`, and freeze `turn_end_ts` when finished."""
    ts_now = time.time() if now is None else float(now)
    conv_id = str(payload.get("conversationId") or "default")
    artifact_dir = str(payload.get("artifactDirectoryPath") or "")
    transcript_path = str(payload.get("transcriptPath") or "")
    state_path = get_state_path(artifact_dir, conv_id, fallback_dir=fallback_dir)

    found = _find_last_planner_for_hook(transcript_path)
    if found is None:
        return {}

    last_planner, next_entry, last_idx = found
    state = load_json_safe(state_path, {})
    inv_start_ts = float(state.get("inv_start_ts") or 0.0)
    has_tool_calls = bool(last_planner.get("tool_calls"))

    last_user_idx = state.get("last_user_step_idx")
    raw_step_idx = last_planner.get("step_index")
    planner_step_idx = int(raw_step_idx) if raw_step_idx is not None else last_idx
    belongs_to_turn = last_user_idx is None or planner_step_idx > int(last_user_idx)
    already_counted = state.get("last_counted_step_idx") == planner_step_idx

    step_model_s = 0.0
    inv_elapsed = (ts_now - inv_start_ts) if (inv_start_ts > 0 and ts_now >= inv_start_ts) else None
    if belongs_to_turn and not already_counted:
        if has_tool_calls:
            p_ts = parse_iso_ts(last_planner.get("created_at"))
            next_ts = parse_iso_ts(next_entry.get("created_at")) if next_entry is not None else None
            if next_ts is not None and p_ts is not None and next_ts >= p_ts:
                # Transcript timestamps are integer-second precision. When `next_ts == p_ts`, avoid
                # clamping to 0.2s (which causes artificial tok/s spikes); prefer float hook bounds.
                if next_ts > p_ts:
                    if inv_start_ts > 0 and p_ts <= inv_start_ts < next_ts:
                        est = next_ts - inv_start_ts
                    else:
                        est = next_ts - p_ts
                    step_model_s = min(est, inv_elapsed) if inv_elapsed is not None else est
                elif inv_elapsed is not None:
                    step_model_s = inv_elapsed if inv_elapsed <= 3.0 else 0.5
                else:
                    step_model_s = 0.5
                step_model_s = max(step_model_s, 0.2)
            elif inv_elapsed is not None:
                step_model_s = max(inv_elapsed, 0.1)
            elif p_ts is not None and ts_now >= p_ts:
                step_model_s = max(ts_now - p_ts, 0.1)
        else:
            if inv_elapsed is not None:
                step_model_s = max(inv_elapsed, 0.1)
            else:
                p_ts = parse_iso_ts(last_planner.get("created_at"))
                if p_ts is not None and ts_now >= p_ts:
                    step_model_s = max(ts_now - p_ts, 0.1)

        step_output_tok = int(last_planner.get("output_tokens") or 0)
        if step_model_s > 0:
            state["turn_model_s"] = float(state.get("turn_model_s") or 0.0) + step_model_s
            state["turn_output_tok"] = int(state.get("turn_output_tok") or 0) + step_output_tok
            state["total_model_s"] = float(state.get("total_model_s") or 0.0) + step_model_s
            state["total_output_tok_timed"] = (
                int(state.get("total_output_tok_timed") or 0) + step_output_tok
            )
            state["last_counted_step_idx"] = planner_step_idx

    state["in_flight"] = False
    state["last_hook_ts"] = ts_now
    last_status = str(last_planner.get("status") or "")
    if belongs_to_turn and (not has_tool_calls or last_status in ("CANCELED", "ERROR")):
        state["turn_end_ts"] = ts_now

    save_json_safe(state_path, state)
    return {}


def compute_turn_metrics(
    entries: list[dict[str, Any]],
    last_turn_entry_idx: int,
    planner_steps: list[tuple[int, dict[str, Any]]],
    state: dict[str, Any],
    db_meta: dict[str, Any],
    *,
    file_age_s: float | None = None,
    target_path: Path | None = None,
    now: float | None = None,
) -> dict[str, Any]:
    """Derive current-turn running status, latency, and token throughput from hook state, DB status, and transcript."""
    ts_now = time.time() if now is None else float(now)
    last_user_step_idx = (
        entries[last_turn_entry_idx].get("step_index") if last_turn_entry_idx >= 0 else None
    )
    if last_turn_entry_idx >= 0:
        u_ts = parse_iso_ts(entries[last_turn_entry_idx].get("created_at"))
    else:
        u_ts = None
        for item in entries:
            ts = parse_iso_ts(item.get("created_at"))
            if ts is not None:
                u_ts = ts
                break
    db_user_ts = parse_iso_ts(db_meta.get("last_user_input_time"))
    db_user_idx = db_meta.get("last_user_input_step_index")
    if (
        db_user_ts
        and last_user_step_idx is not None
        and db_user_idx == last_user_step_idx
    ):
        u_ts = db_user_ts
    state_matches_turn = (
        (last_user_step_idx is not None and state.get("last_user_step_idx") == last_user_step_idx)
        or (
            last_user_step_idx is None
            and state.get("last_user_step_idx") is None
            and "turn_start_ts" in state
        )
    )

    turn_start_ts = float(state.get("turn_start_ts") or 0.0) if state_matches_turn else 0.0
    if u_ts and (turn_start_ts <= 0 or (last_user_step_idx is not None and abs(turn_start_ts - u_ts) > 2.0)):
        # Prefer the authoritative USER_INPUT timestamp when hook state was missing or shifted
        turn_start_ts = u_ts
    turn_end_ts = float(state.get("turn_end_ts") or 0.0) if state_matches_turn else 0.0
    turn_model_s = float(state.get("turn_model_s") or 0.0) if state_matches_turn else 0.0
    last_hook_ts = float(state.get("last_hook_ts") or 0.0) if state_matches_turn else 0.0
    hook_in_flight = bool(
        state_matches_turn
        and state.get("in_flight")
        and last_hook_ts > 0
        and (ts_now - last_hook_ts) < 600
    )

    if file_age_s is None:
        if target_path is not None:
            try:
                file_age_s = ts_now - target_path.stat().st_mtime
            except Exception:
                file_age_s = 9999.0
        else:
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
        # Never use current wall clock once finished so latency freezes cleanly.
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
            turn_latency_s = max(ts_now - ref_start, 0.0)
        elif ref_start > 0 and turn_end_ts >= ref_start:
            turn_latency_s = turn_end_ts - ref_start
        elif ref_start > 0 and last_turn_step is not None:
            step_end_ts = parse_iso_ts(last_turn_step.get("created_at"))
            turn_latency_s = max(
                (step_end_ts - ref_start) if (step_end_ts and step_end_ts >= ref_start) else 0.0,
                turn_model_s,
            )
        else:
            turn_latency_s = turn_model_s

    turn_out_timed = int(state.get("turn_output_tok") or 0) if state_matches_turn else 0
    turn_tok_per_s = (turn_out_timed / turn_model_s) if turn_model_s > 0 else 0.0

    total_model_s = float(state.get("total_model_s") or 0.0)
    total_out_timed = int(state.get("total_output_tok_timed") or 0)
    session_tok_per_s = (total_out_timed / total_model_s) if total_model_s > 0 else 0.0

    return {
        "is_running": is_running,
        "turn_latency_s": turn_latency_s,
        "turn_model_s": turn_model_s,
        "total_model_s": total_model_s,
        "turn_tok_per_s": turn_tok_per_s,
        "session_tok_per_s": session_tok_per_s,
    }
