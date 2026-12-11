#!/usr/bin/env python3
"""Antigravity lifecycle hook: records high-precision per-turn and model timing for telemetry-panel."""

from __future__ import annotations

import datetime as dt
import json
import sys
import time
from pathlib import Path
from typing import Any


HOOK_DIR = Path(__file__).resolve().parent


def load_json_safe(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def save_json_safe(path: Path, data: Any) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=True), encoding="utf-8")
    except Exception:
        pass


def parse_iso_ts(value: str | None) -> float | None:
    if not value:
        return None
    try:
        if value.endswith("Z"):
            value = value[:-1] + "+00:00"
        return dt.datetime.fromisoformat(value).timestamp()
    except Exception:
        return None


def read_transcript(transcript_path: str) -> list[dict[str, Any]]:
    path = Path(transcript_path)
    if not path.is_file():
        return []
    entries: list[dict[str, Any]] = []
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fp:
            for line in fp:
                line = line.strip()
                if not line:
                    continue
                try:
                    entries.append(json.loads(line))
                except Exception:
                    continue
    except Exception:
        return []
    return entries


def get_state_path(artifact_dir: str, conv_id: str) -> Path:
    if artifact_dir:
        return Path(artifact_dir) / "scratch" / ".telemetry_state.json"
    return HOOK_DIR / f".state_{conv_id or 'default'}.json"


def get_last_user_step_info(transcript_path: str) -> tuple[int | None, float | None]:
    entries = read_transcript(transcript_path)
    for item in reversed(entries):
        if item.get("type") == "USER_INPUT" and item.get("source") == "USER_EXPLICIT":
            idx = item.get("step_index")
            ts = parse_iso_ts(item.get("created_at"))
            return (int(idx) if idx is not None else None), ts
    return None, None


def handle_pre_invocation(payload: dict[str, Any]) -> dict[str, Any]:
    now = time.time()
    conv_id = str(payload.get("conversationId") or "default")
    artifact_dir = str(payload.get("artifactDirectoryPath") or "")
    transcript_path = str(payload.get("transcriptPath") or "")
    inv_num = int(payload.get("invocationNum") or 0)
    state_path = get_state_path(artifact_dir, conv_id)

    state = load_json_safe(state_path, {})
    last_user_idx, last_user_ts = get_last_user_step_info(transcript_path)

    # Reset turn metrics only when a new explicit USER_INPUT starts (not on background-task/subagent wakeups).
    is_new_user_turn = (
        last_user_idx is not None and state.get("last_user_step_idx") != last_user_idx
    ) or ("turn_start_ts" not in state)

    if is_new_user_turn:
        state["last_user_step_idx"] = last_user_idx
        state["turn_start_ts"] = last_user_ts if (last_user_ts and last_user_ts <= now) else now
        state["turn_model_s"] = 0.0
        state["turn_output_tok"] = 0
        state.pop("turn_end_ts", None)
    elif inv_num == 0:
        # Continuing the same user turn after a background task or subagent wakeup
        state.pop("turn_end_ts", None)

    state["inv_start_ts"] = now
    state["last_inv_num"] = inv_num
    state["in_flight"] = True
    state["last_hook_ts"] = now
    save_json_safe(state_path, state)
    return {}


def handle_post_invocation(payload: dict[str, Any]) -> dict[str, Any]:
    now = time.time()
    conv_id = str(payload.get("conversationId") or "default")
    artifact_dir = str(payload.get("artifactDirectoryPath") or "")
    transcript_path = str(payload.get("transcriptPath") or "")
    state_path = get_state_path(artifact_dir, conv_id)

    entries = read_transcript(transcript_path)
    if not entries:
        return {}

    planner_steps = [
        (idx, item) for idx, item in enumerate(entries) if item.get("type") == "PLANNER_RESPONSE"
    ]
    if not planner_steps:
        return {}

    last_idx, last_planner = planner_steps[-1]
    state = load_json_safe(state_path, {})
    inv_start_ts = float(state.get("inv_start_ts") or 0.0)
    has_tool_calls = bool(last_planner.get("tool_calls"))

    last_user_idx = state.get("last_user_step_idx")
    raw_step_idx = last_planner.get("step_index")
    planner_step_idx = int(raw_step_idx) if raw_step_idx is not None else last_idx
    belongs_to_turn = last_user_idx is None or planner_step_idx > int(last_user_idx)
    already_counted = state.get("last_counted_step_idx") == planner_step_idx

    step_model_s = 0.0
    if belongs_to_turn and not already_counted:
        if has_tool_calls:
            p_ts = parse_iso_ts(last_planner.get("created_at"))
            next_ts = (
                parse_iso_ts(entries[last_idx + 1].get("created_at"))
                if last_idx + 1 < len(entries)
                else None
            )
            if p_ts is not None and next_ts is not None and next_ts >= p_ts:
                step_model_s = max(next_ts - p_ts, 0.2)
            elif inv_start_ts > 0 and now >= inv_start_ts:
                step_model_s = max(now - inv_start_ts, 0.1)
            elif p_ts is not None and now >= p_ts:
                step_model_s = max(now - p_ts, 0.1)
        else:
            if inv_start_ts > 0 and now >= inv_start_ts:
                step_model_s = max(now - inv_start_ts, 0.1)
            else:
                p_ts = parse_iso_ts(last_planner.get("created_at"))
                if p_ts is not None and now >= p_ts:
                    step_model_s = max(now - p_ts, 0.1)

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
    state["last_hook_ts"] = now
    last_status = str(last_planner.get("status") or "")
    if belongs_to_turn and (not has_tool_calls or last_status in ("CANCELED", "ERROR")):
        state["turn_end_ts"] = now

    save_json_safe(state_path, state)
    return {}


def main() -> None:
    try:
        raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        sys.stdout.write("{}")
        return

    event = payload.get("hookEventName") or ""
    if event == "PreInvocation":
        result = handle_pre_invocation(payload)
    elif event == "PostInvocation":
        result = handle_post_invocation(payload)
    else:
        result = {}

    sys.stdout.write(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    main()
