"""Standard-library unit tests for telemetry.timing and hooks/telemetry_hook.py CLI."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from telemetry import timing  # noqa: E402


class ParseIsoTsTests(unittest.TestCase):
    def test_parses_zulu_and_high_precision_fractions(self) -> None:
        ts_z = timing.parse_iso_ts("2026-12-14T10:00:00Z")
        ts_7 = timing.parse_iso_ts("2026-12-14 10:00:00.1234567+00:00")
        self.assertIsNotNone(ts_z)
        self.assertIsNotNone(ts_7)
        self.assertAlmostEqual(ts_7 - ts_z, 0.123456, places=6)

    def test_invalid_inputs_return_none(self) -> None:
        self.assertIsNone(timing.parse_iso_ts(None))
        self.assertIsNone(timing.parse_iso_ts(""))
        self.assertIsNone(timing.parse_iso_ts("not-a-timestamp"))


class JsonAndTranscriptCacheTests(unittest.TestCase):
    def test_atomic_save_leaves_no_tmp_and_load_recovers_corrupt(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "sub" / ".telemetry_state.json"
            data = {"last_user_step_idx": 3, "turn_start_ts": 100.5, "in_flight": True}
            timing.save_json_safe(p, data)
            self.assertEqual(timing.load_json_safe(p, {}), data)
            leftovers = [f.name for f in p.parent.iterdir() if f.name.endswith(".tmp")]
            self.assertEqual(leftovers, [])

            p.write_text("{corrupt", encoding="utf-8")
            self.assertEqual(timing.load_json_safe(p, {"fallback": 1}), {"fallback": 1})

    def test_transcript_cache_eviction_and_invalidation(self) -> None:
        with timing._TRANSCRIPT_LOCK:
            timing._TRANSCRIPT_CACHE.clear()
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            paths = []
            for i in range(10):
                tx = tdir / f"t_{i}.jsonl"
                tx.write_text(json.dumps({"step": i}) + "\n", encoding="utf-8")
                paths.append(tx)
                self.assertEqual(timing.read_transcript(tx), [{"step": i}])

            with timing._TRANSCRIPT_LOCK:
                self.assertLessEqual(len(timing._TRANSCRIPT_CACHE), timing._MAX_TRANSCRIPT_CACHE)
                self.assertNotIn(str(paths[0]), timing._TRANSCRIPT_CACHE)

            # Mutating the last file invalidates its cache entry
            paths[-1].write_text(json.dumps({"step": 99}) + "\n\n{bad json\n", encoding="utf-8")
            self.assertEqual(timing.read_transcript(paths[-1]), [{"step": 99}])

    def test_transcript_incremental_append_and_same_second_tool_latency(self) -> None:
        with timing._TRANSCRIPT_LOCK:
            timing._TRANSCRIPT_CACHE.clear()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tx = root / "growing.jsonl"
            tx.write_text(
                json.dumps({
                    "type": "USER_INPUT",
                    "source": "USER_EXPLICIT",
                    "step_index": 0,
                    "created_at": "2026-12-14T10:00:00Z",
                }) + "\n",
                encoding="utf-8",
            )
            first = timing.read_transcript(tx)
            self.assertEqual(len(first), 1)

            # Append two lines without modifying earlier bytes -> incremental path
            with tx.open("a", encoding="utf-8") as fp:
                fp.write(json.dumps({
                    "type": "PLANNER_RESPONSE",
                    "step_index": 1,
                    "status": "DONE",
                    "tool_calls": [{"name": "read_file"}],
                    "output_tokens": 200,
                    "created_at": "2026-12-14T10:00:01Z",
                }) + "\n")
                fp.write(json.dumps({
                    "type": "GENERIC",
                    "step_index": 2,
                    "status": "DONE",
                    "created_at": "2026-12-14T10:00:01Z",
                }) + "\n")
            grown = timing.read_transcript(tx)
            self.assertEqual(len(grown), 3)
            self.assertEqual(grown[1]["output_tokens"], 200)

            # Same-second tool step uses float hook duration (not 0.2s spike)
            conv_dir = root / "conv_same_sec"
            u_ts = timing.parse_iso_ts("2026-12-14T10:00:00Z")
            assert u_ts is not None
            timing.handle_pre_invocation(
                {
                    "conversationId": "conv_same_sec",
                    "artifactDirectoryPath": str(conv_dir),
                    "transcriptPath": str(tx),
                    "invocationNum": 0,
                },
                now=u_ts + 0.1,
            )
            timing.handle_post_invocation(
                {
                    "conversationId": "conv_same_sec",
                    "artifactDirectoryPath": str(conv_dir),
                    "transcriptPath": str(tx),
                },
                now=u_ts + 1.3,
            )
            state = timing.load_json_safe(conv_dir / "scratch" / ".telemetry_state.json", {})
            self.assertAlmostEqual(state["turn_model_s"], 1.2, places=3)


class HookLifecycleAndMetricsTests(unittest.TestCase):
    def test_multi_step_turn_and_background_wakeup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            conv_dir = root / "conv1"
            tx = root / "transcript.jsonl"
            tx.write_text(
                "\n".join([
                    json.dumps({
                        "type": "USER_INPUT",
                        "source": "USER_EXPLICIT",
                        "step_index": 5,
                        "created_at": "2026-12-14T10:00:00Z",
                    }),
                ]) + "\n",
                encoding="utf-8",
            )
            u_ts = timing.parse_iso_ts("2026-12-14T10:00:00Z")
            assert u_ts is not None

            timing.handle_pre_invocation(
                {
                    "conversationId": "conv1",
                    "artifactDirectoryPath": str(conv_dir),
                    "transcriptPath": str(tx),
                    "invocationNum": 0,
                },
                active_conv_path=root / ".active_conv.json",
                now=u_ts + 0.5,
            )
            state_path = conv_dir / "scratch" / ".telemetry_state.json"
            state = timing.load_json_safe(state_path, {})
            self.assertTrue(state["in_flight"])
            self.assertEqual(state["last_user_step_idx"], 5)
            active_hint = timing.load_json_safe(root / ".active_conv.json", {})
            self.assertEqual(active_hint.get("conversationId"), "conv1")

            # Subagent without USER_EXPLICIT must not overwrite .active_conv.json
            sub_tx = root / "sub_tx.jsonl"
            sub_tx.write_text(json.dumps({"type": "SYSTEM_MESSAGE", "step_index": 0}) + "\n", encoding="utf-8")
            timing.handle_pre_invocation(
                {
                    "conversationId": "sub_conv",
                    "artifactDirectoryPath": str(root / "sub_conv"),
                    "transcriptPath": str(sub_tx),
                    "invocationNum": 0,
                },
                active_conv_path=root / ".active_conv.json",
                now=u_ts + 0.8,
            )
            self.assertEqual(timing.load_json_safe(root / ".active_conv.json", {}).get("conversationId"), "conv1")

            # Planner calls a tool -> turn not finished yet
            entries = timing.read_transcript(tx, cache=False)
            p_iso_1 = "2026-12-14T10:00:02Z"
            tx.write_text(
                tx.read_text(encoding="utf-8") + json.dumps({
                    "type": "PLANNER_RESPONSE",
                    "step_index": 6,
                    "status": "DONE",
                    "tool_calls": [{"name": "run_command"}],
                    "output_tokens": 120,
                    "created_at": p_iso_1,
                }) + "\n",
                encoding="utf-8",
            )
            timing.handle_post_invocation(
                {
                    "conversationId": "conv1",
                    "artifactDirectoryPath": str(conv_dir),
                    "transcriptPath": str(tx),
                },
                now=u_ts + 2.5,
            )
            state = timing.load_json_safe(state_path, {})
            self.assertFalse(state["in_flight"])
            self.assertNotIn("turn_end_ts", state)
            self.assertAlmostEqual(state["turn_model_s"], 2.0, places=3)

            # Background task wakeup continues same turn without resetting counters
            timing.handle_pre_invocation(
                {
                    "conversationId": "conv1",
                    "artifactDirectoryPath": str(conv_dir),
                    "transcriptPath": str(tx),
                    "invocationNum": 0,
                },
                now=u_ts + 5.0,
            )
            state = timing.load_json_safe(state_path, {})
            self.assertAlmostEqual(state["turn_model_s"], 2.0, places=3)
            self.assertEqual(state["turn_output_tok"], 120)

            # Final planner reply finishes turn
            tx.write_text(
                tx.read_text(encoding="utf-8") + json.dumps({
                    "type": "PLANNER_RESPONSE",
                    "step_index": 7,
                    "status": "DONE",
                    "output_tokens": 300,
                    "created_at": "2026-12-14T10:00:06Z",
                }) + "\n",
                encoding="utf-8",
            )
            timing.handle_post_invocation(
                {
                    "conversationId": "conv1",
                    "artifactDirectoryPath": str(conv_dir),
                    "transcriptPath": str(tx),
                },
                now=u_ts + 7.0,
            )
            state = timing.load_json_safe(state_path, {})
            self.assertAlmostEqual(state["turn_end_ts"], u_ts + 7.0, places=3)
            self.assertAlmostEqual(state["turn_model_s"], 4.0, places=3)
            self.assertEqual(state["turn_output_tok"], 420)

            entries = timing.read_transcript(tx, cache=False)
            planner_steps = [(i, e) for i, e in enumerate(entries) if e.get("type") == "PLANNER_RESPONSE"]
            metrics = timing.compute_turn_metrics(
                entries,
                0,
                planner_steps,
                state,
                {},
                file_age_s=2.0,
                now=u_ts + 20.0,
            )
            self.assertFalse(metrics["is_running"])
            self.assertAlmostEqual(metrics["turn_latency_s"], 7.0, places=3)
            self.assertAlmostEqual(metrics["turn_tok_per_s"], 105.0, places=2)

    def test_compact_checkpoint_canceled_error_and_live_db_status(self) -> None:
        t0 = timing.parse_iso_ts("2026-12-14T10:00:00Z")
        assert t0 is not None
        user_entry = {
            "type": "USER_INPUT",
            "source": "USER_EXPLICIT",
            "step_index": 1,
            "created_at": "2026-12-14T10:00:00Z",
        }

        # /compact -> CHECKPOINT DONE freezes immediately
        compact_entries = [
            user_entry,
            {"type": "CHECKPOINT", "status": "DONE", "created_at": "2026-12-14T10:00:04Z"},
        ]
        m_compact = timing.compute_turn_metrics(
            compact_entries, 0, [], {}, {}, file_age_s=1.0, now=t0 + 100.0
        )
        self.assertFalse(m_compact["is_running"])
        self.assertAlmostEqual(m_compact["turn_latency_s"], 4.0, places=3)

        # User CANCELED freezes immediately
        cancel_entries = [
            user_entry,
            {"type": "PLANNER_RESPONSE", "status": "CANCELED", "created_at": "2026-12-14T10:00:03Z"},
        ]
        m_cancel = timing.compute_turn_metrics(
            cancel_entries, 0, [(1, cancel_entries[1])], {}, {}, file_age_s=0.5, now=t0 + 50.0
        )
        self.assertFalse(m_cancel["is_running"])
        self.assertAlmostEqual(m_cancel["turn_latency_s"], 3.0, places=3)

        # Error <10s stays pending, >=10s freezes
        err_entries = [
            user_entry,
            {"type": "ERROR_MESSAGE", "status": "ERROR", "created_at": "2026-12-14T10:00:02Z"},
        ]
        m_err_fresh = timing.compute_turn_metrics(
            err_entries, 0, [], {}, {}, file_age_s=3.0, now=t0 + 5.0
        )
        self.assertTrue(m_err_fresh["is_running"])
        m_err_stale = timing.compute_turn_metrics(
            err_entries, 0, [], {}, {}, file_age_s=12.0, now=t0 + 14.0
        )
        self.assertFalse(m_err_stale["is_running"])
        self.assertAlmostEqual(m_err_stale["turn_latency_s"], 2.0, places=3)

        # DB live status overrides fallback heuristics
        m_db_run = timing.compute_turn_metrics(
            [user_entry], 0, [], {}, {"status": "CASCADE_RUN_STATUS_RUNNING"}, file_age_s=99.0, now=t0 + 15.0
        )
        self.assertTrue(m_db_run["is_running"])
        self.assertAlmostEqual(m_db_run["turn_latency_s"], 15.0, places=3)

    def test_hook_cli_standalone_invocation(self) -> None:
        hook_script = REPO_ROOT / "hooks" / "telemetry_hook.py"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            conv_dir = root / "cli_conv"
            tx = root / "tx.jsonl"
            tx.write_text(
                json.dumps({
                    "type": "USER_INPUT",
                    "source": "USER_EXPLICIT",
                    "step_index": 2,
                    "created_at": "2026-12-14T10:00:00Z",
                }) + "\n",
                encoding="utf-8",
            )
            payload = {
                "hookEventName": "PreInvocation",
                "conversationId": "cli_conv",
                "artifactDirectoryPath": str(conv_dir),
                "transcriptPath": str(tx),
                "invocationNum": 0,
            }
            res = subprocess.run(
                [sys.executable, str(hook_script)],
                input=json.dumps(payload),
                text=True,
                encoding="utf-8",
                cwd=str(root),
                capture_output=True,
                check=True,
            )
            self.assertEqual(res.stdout.strip(), "{}")
            saved = timing.load_json_safe(conv_dir / "scratch" / ".telemetry_state.json", {})
            self.assertTrue(saved.get("in_flight"))
            self.assertEqual(saved.get("last_user_step_idx"), 2)

    def test_subagent_without_user_explicit_keeps_hook_timing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sub_dir = root / "sub1"
            sub_tx = root / "sub_tx.jsonl"
            t0 = timing.parse_iso_ts("2026-12-14T10:00:00Z")
            assert t0 is not None
            sub_tx.write_text(
                json.dumps({
                    "type": "SYSTEM_MESSAGE",
                    "step_index": 0,
                    "created_at": "2026-12-14T10:00:00Z",
                }) + "\n",
                encoding="utf-8",
            )
            timing.handle_pre_invocation(
                {
                    "conversationId": "sub1",
                    "artifactDirectoryPath": str(sub_dir),
                    "transcriptPath": str(sub_tx),
                    "invocationNum": 0,
                },
                now=t0 + 0.2,
            )
            with sub_tx.open("a", encoding="utf-8") as fp:
                fp.write(
                    json.dumps({
                        "type": "PLANNER_RESPONSE",
                        "step_index": 1,
                        "status": "DONE",
                        "output_tokens": 200,
                        "created_at": "2026-12-14T10:00:02Z",
                    }) + "\n"
                )
            timing.handle_post_invocation(
                {
                    "conversationId": "sub1",
                    "artifactDirectoryPath": str(sub_dir),
                    "transcriptPath": str(sub_tx),
                },
                now=t0 + 2.2,
            )
            state = timing.load_json_safe(sub_dir / "scratch" / ".telemetry_state.json", {})
            entries = timing.read_transcript(sub_tx, cache=False)
            planner_steps = [(i, e) for i, e in enumerate(entries) if e.get("type") == "PLANNER_RESPONSE"]
            metrics = timing.compute_turn_metrics(
                entries,
                -1,
                planner_steps,
                state,
                {"status": "CASCADE_RUN_STATUS_IDLE"},
                file_age_s=1.0,
                now=t0 + 20.0,
            )
            self.assertFalse(metrics["is_running"])
            self.assertAlmostEqual(metrics["turn_latency_s"], 2.0, places=2)
            self.assertAlmostEqual(metrics["turn_model_s"], 2.0, places=2)
            self.assertAlmostEqual(metrics["turn_tok_per_s"], 100.0, places=1)

    def test_reverse_tail_scan_handles_large_multichunk_transcript_with_utf8(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            conv_dir = root / "big_conv"
            tx = root / "big_tx.jsonl"
            t0 = timing.parse_iso_ts("2026-12-14T10:00:00Z")
            assert t0 is not None
            lines = [
                json.dumps({
                    "type": "USER_INPUT",
                    "source": "USER_EXPLICIT",
                    "step_index": 10,
                    "content": "跨分块中文测试",
                    "created_at": "2026-12-14T10:00:00Z",
                }, ensure_ascii=False),
            ]
            # Insert >150KB of GENERIC tool output lines so reverse reader crosses multiple 64KB chunks
            pad = "日志内容中文填充-" * 180
            for i in range(11, 71):
                lines.append(json.dumps({
                    "type": "GENERIC",
                    "step_index": i,
                    "content": pad,
                    "created_at": "2026-12-14T10:00:01Z",
                }, ensure_ascii=False))
            lines.append(json.dumps({
                "type": "PLANNER_RESPONSE",
                "step_index": 71,
                "status": "DONE",
                "tool_calls": [{"name": "read_file"}],
                "output_tokens": 300,
                "created_at": "2026-12-14T10:00:02Z",
            }))
            lines.append(json.dumps({
                "type": "GENERIC",
                "step_index": 72,
                "status": "DONE",
                "created_at": "2026-12-14T10:00:04Z",
            }))
            # Omit trailing newline intentionally to verify EOF edge handling
            tx.write_bytes("\n".join(lines).encode("utf-8"))
            self.assertGreater(tx.stat().st_size, 150_000)

            u_idx, u_ts = timing.get_last_user_step_info(tx)
            self.assertEqual(u_idx, 10)
            self.assertAlmostEqual(u_ts, t0, places=3)

            timing.handle_pre_invocation(
                {
                    "conversationId": "big_conv",
                    "artifactDirectoryPath": str(conv_dir),
                    "transcriptPath": str(tx),
                    "invocationNum": 0,
                },
                now=t0 + 0.5,
            )
            timing.handle_post_invocation(
                {
                    "conversationId": "big_conv",
                    "artifactDirectoryPath": str(conv_dir),
                    "transcriptPath": str(tx),
                },
                now=t0 + 4.5,
            )
            state = timing.load_json_safe(conv_dir / "scratch" / ".telemetry_state.json", {})
            self.assertEqual(state["last_user_step_idx"], 10)
            self.assertEqual(state["turn_output_tok"], 300)
            self.assertAlmostEqual(state["turn_model_s"], 2.0, places=2)


if __name__ == "__main__":
    unittest.main()
