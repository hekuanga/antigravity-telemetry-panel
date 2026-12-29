#!/usr/bin/env python3
"""Antigravity lifecycle hook: thin CLI adapter delegating turn timing persistence to telemetry.timing."""

from __future__ import annotations

import json
import sys
from pathlib import Path


HOOK_DIR = Path(__file__).resolve().parent
PLUGIN_ROOT = HOOK_DIR.parent
if str(PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(PLUGIN_ROOT))

from telemetry.timing import (  # noqa: E402
    handle_post_invocation,
    handle_pre_invocation,
)


def main() -> None:
    """Read hook JSON payload from stdin, dispatch event, and write empty JSON acknowledgment."""
    try:
        raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        sys.stdout.write("{}")
        return

    event = payload.get("hookEventName") or ""
    if event == "PreInvocation":
        result = handle_pre_invocation(
            payload,
            fallback_dir=HOOK_DIR,
            active_conv_path=PLUGIN_ROOT / ".active_conv.json",
        )
    elif event == "PostInvocation":
        result = handle_post_invocation(payload, fallback_dir=HOOK_DIR)
    else:
        result = {}

    sys.stdout.write(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    main()
