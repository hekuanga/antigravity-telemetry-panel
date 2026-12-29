"""Offline standard-library unit tests for telemetry.store.SettingsStore and TelemetryStore."""

from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from telemetry.pricing import PricingCatalog  # noqa: E402
from telemetry.store import SettingsStore, TelemetryStore, extract_title  # noqa: E402


class ExtractTitleTests(unittest.TestCase):
    def test_extracts_user_request_tag_and_truncates(self) -> None:
        entries = [
            {
                "type": "USER_INPUT",
                "source": "USER_EXPLICIT",
                "content": "ctx\n<USER_REQUEST>\n  修复 多会话   跳转问题 \n</USER_REQUEST>",
            }
        ]
        self.assertEqual(extract_title(entries, "abcdef123456"), "修复 多会话 跳转问题")
        self.assertEqual(extract_title([], "abcdef123456"), "abcdef12")


class SettingsStoreTests(unittest.TestCase):
    def test_clamping_legacy_migration_and_cache_invalidation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            sp = Path(tmp) / "settings.json"
            # Pre-seed with legacy top-level visibleSections/pageSize only
            sp.write_text(
                json.dumps({"visibleSections": {"hero": True, "today": False}, "pageSize": 25}),
                encoding="utf-8",
            )
            store = SettingsStore(sp)
            self.assertEqual(store.refresh_interval_ms(), 3000)
            prefs = store.ui_preferences()
            self.assertFalse(prefs["visibleSections"]["today"])
            self.assertEqual(prefs["pageSize"], 25)

            self.assertEqual(store.set_refresh_interval_ms(100), 500)
            self.assertEqual(store.set_refresh_interval_ms(999999), 60000)

            updated = store.update_ui_preferences({
                "preset": "custom",
                "moduleOrder": ["records", "hero"],
                "showPriceSub": True,
                "recordCols": "full",
                "cardStyle": "cards",
                "pageSize": 2,
            })
            self.assertEqual(updated["preset"], "custom")
            self.assertEqual(updated["moduleOrder"][:2], ["records", "hero"])
            self.assertEqual(len(updated["moduleOrder"]), 5)
            self.assertEqual(updated["pageSize"], 4)
            self.assertTrue(updated["showPriceSub"])

            fields = store.snapshot_fields()
            self.assertEqual(fields["refreshIntervalMs"], 60000)
            self.assertEqual(fields["uiPreferences"]["cardStyle"], "cards")


class TelemetryStoreTests(unittest.TestCase):
    def _init_db(self, db_path: Path, rows: list[tuple[Any, ...]]) -> None:
        conn = sqlite3.connect(db_path)
        conn.execute(
            """
            CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                title TEXT,
                status TEXT,
                not_fully_idle INTEGER,
                last_user_input_time TEXT,
                last_user_input_step_index INTEGER,
                nesting_depth INTEGER,
                parent_conversation_id TEXT
            )
            """
        )
        conn.executemany(
            "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            rows,
        )
        conn.commit()
        conn.close()

    def test_empty_directory_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat = PricingCatalog(root / "pricing.json", root / "online.json")
            settings = SettingsStore(root / "settings.json")
            store = TelemetryStore(root, cat, settings)
            snap = store.collect_snapshot()
            self.assertTrue(snap["empty"])
            self.assertEqual(snap["conversations"], [])
            self.assertEqual(snap["todayTokens"], 0)
            self.assertEqual(snap["refreshIntervalMs"], 3000)

    def test_ranking_truncation_and_today_cache_recomputes_on_price_change(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat = PricingCatalog(root / "pricing.json", root / "online.json")
            settings = SettingsStore(root / "settings.json")
            cat.save_override({
                "usdToCny": 7.0,
                "customRate": True,
                "modelKey": "gemini-test",
                "inputPerM": 1.0,
                "cacheReadPerM": 0.1,
                "outputPerM": 10.0,
            })

            now_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            yesterday_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 86400 * 2))

            # Prepare 3 conversations: bg running, active user, subagent
            brain = root / "brain"
            for cid in ("conv_bg", "conv_main", "conv_sub"):
                (brain / cid / ".system_generated" / "logs").mkdir(parents=True)

            bg_tx = brain / "conv_bg" / ".system_generated" / "logs" / "transcript.jsonl"
            bg_tx.write_text(
                json.dumps({"type": "USER_INPUT", "source": "USER_EXPLICIT", "step_index": 0, "created_at": yesterday_utc}) + "\n",
                encoding="utf-8",
            )

            main_lines = [
                json.dumps({"type": "USER_INPUT", "source": "USER_EXPLICIT", "step_index": 0, "content": "主会话测试", "created_at": now_utc}),
            ]
            # Yesterday step should be excluded from todayTotals
            main_lines.append(json.dumps({
                "type": "PLANNER_RESPONSE",
                "model": "gemini-test",
                "input_tokens": 500_000,
                "cache_read_tokens": 0,
                "output_tokens": 0,
                "status": "DONE",
                "created_at": yesterday_utc,
            }))
            # 6 steps today (test truncation limit=4)
            for s in range(6):
                main_lines.append(json.dumps({
                    "type": "PLANNER_RESPONSE",
                    "model": "gemini-test",
                    "input_tokens": 100_000,
                    "cache_read_tokens": 0,
                    "output_tokens": 0,
                    "status": "DONE",
                    "created_at": now_utc,
                }))
            main_tx = brain / "conv_main" / ".system_generated" / "logs" / "transcript.jsonl"
            main_tx.write_text("\n".join(main_lines) + "\n", encoding="utf-8")

            sub_tx = brain / "conv_sub" / ".system_generated" / "logs" / "transcript.jsonl"
            sub_tx.write_text(json.dumps({"type": "PLANNER_RESPONSE", "input_tokens": 10, "output_tokens": 5, "created_at": now_utc}) + "\n", encoding="utf-8")

            now = time.time()
            os.utime(main_tx, (now - 30, now - 30))
            os.utime(bg_tx, (now - 1, now - 1))
            os.utime(sub_tx, (now, now))

            self._init_db(
                root / "conversation_summaries.db",
                [
                    ("conv_bg", "后台任务", "CASCADE_RUN_STATUS_RUNNING", 1, yesterday_utc, 0, 0, ""),
                    ("conv_main", "", "CASCADE_RUN_STATUS_IDLE", 0, now_utc, 0, 0, ""),
                    ("conv_sub", "子代理", "CASCADE_RUN_STATUS_RUNNING", 1, "0001-01-01 00:00:00+00:00", -1, 1, "conv_bg"),
                ],
            )

            store = TelemetryStore(root, cat, settings, default_lite_steps=4)
            snap_lite = store.collect_snapshot()
            self.assertEqual(snap_lite["conversationId"], "conv_main")
            self.assertEqual(snap_lite["title"], "主会话测试")
            self.assertEqual(snap_lite["recentStepsTotal"], 7)
            self.assertEqual(len(snap_lite["recentSteps"]), 4)
            self.assertTrue(snap_lite["recentStepsTruncated"])
            # 6 * 100k = 600k tokens @ $1/1M * 7 = 4.2 CNY today
            self.assertAlmostEqual(snap_lite["todayCostCny"], 4.2, places=3)

            snap_full = store.collect_snapshot(full_steps=True)
            self.assertEqual(len(snap_full["recentSteps"]), 7)
            self.assertFalse(snap_full["recentStepsTruncated"])

            # Updating local price invalidates todayCostCny automatically without clearing private dicts
            cat.save_override({
                "usdToCny": 7.0,
                "customRate": True,
                "modelKey": "gemini-test",
                "inputPerM": 2.0,
                "cacheReadPerM": 0.1,
                "outputPerM": 10.0,
            })
            snap_updated = store.collect_snapshot()
            self.assertAlmostEqual(snap_updated["todayCostCny"], 8.4, places=3)
            # Subagent should be excluded from top-level dropdown list and included in todayBreakdown
            self.assertNotIn("conv_sub", [c["id"] for c in snap_updated["conversations"]])
            self.assertGreaterEqual(len(snap_updated["todayBreakdown"]), 1)
            self.assertEqual(snap_updated["todayBreakdown"][0]["id"], "conv_main")

    def test_subagent_rollup_and_checkpoint_context_reset(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat = PricingCatalog(root / "pricing.json", root / "online.json")
            settings = SettingsStore(root / "settings.json")
            cat.save_override({
                "usdToCny": 10.0,
                "customRate": True,
                "modelKey": "gemini-test",
                "inputPerM": 1.0,
                "cacheReadPerM": 0.1,
                "outputPerM": 10.0,
                "contextWindow": 200_000,
            })

            now_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            brain = root / "brain"
            for cid in ("parent_1", "child_1"):
                (brain / cid / ".system_generated" / "logs").mkdir(parents=True)

            # Parent had 150k prompt then ran /compact CHECKPOINT outputting 8k summary
            (brain / "parent_1" / ".system_generated" / "logs" / "transcript.jsonl").write_text(
                "\n".join([
                    json.dumps({"type": "USER_INPUT", "source": "USER_EXPLICIT", "step_index": 0, "content": "父会话", "created_at": now_utc}),
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-test", "input_tokens": 100_000, "cache_read_tokens": 50_000, "output_tokens": 1_000, "status": "DONE", "created_at": now_utc}),
                    json.dumps({"type": "CHECKPOINT", "model": "gemini-test", "input_tokens": 10_000, "cache_read_tokens": 140_000, "output_tokens": 8_000, "status": "DONE", "created_at": now_utc}),
                ]) + "\n",
                encoding="utf-8",
            )
            # Child subagent spent 100k output tokens ($1.00 = ¥10.0)
            (brain / "child_1" / ".system_generated" / "logs" / "transcript.jsonl").write_text(
                json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-test", "input_tokens": 0, "cache_read_tokens": 0, "output_tokens": 100_000, "status": "DONE", "created_at": now_utc}) + "\n",
                encoding="utf-8",
            )
            self._init_db(
                root / "conversation_summaries.db",
                [
                    ("parent_1", "父会话", "CASCADE_RUN_STATUS_IDLE", 0, now_utc, 0, 0, ""),
                    ("child_1", "子代理", "CASCADE_RUN_STATUS_IDLE", 0, now_utc, -1, 1, "parent_1"),
                ],
            )
            store = TelemetryStore(root, cat, settings)
            snap = store.collect_snapshot("parent_1")
            # /compact CHECKPOINT resets displayed context to compacted output (8k / 200k = 4.0%)
            self.assertTrue(snap["ctxCompacted"])
            self.assertEqual(snap["ctxUsedTokens"], 8_000)
            self.assertAlmostEqual(snap["ctxPct"], 4.0, places=1)
            # Subagent cost (¥10.0) rolled into parent sessionCostCny by default
            self.assertEqual(snap["subagentCount"], 1)
            self.assertAlmostEqual(snap["subagentCostCny"], 10.0, places=3)
            self.assertAlmostEqual(snap["sessionCostCny"], snap["mainSessionCostCny"] + 10.0, places=3)

            # Disabling includeSubagents excludes child from sessionCostCny while keeping subagentCostCny visible
            # With includeSubagents enabled, token split & modelBreakdown reconcile tightly with sessionCostCny
            self.assertEqual(snap["totalIn"] + snap["totalCache"] + snap["totalOut"], snap["totalTokens"])
            self.assertAlmostEqual(
                sum(m["costCny"] for m in snap["modelBreakdown"]),
                snap["sessionCostCny"],
                places=2,
            )
            self.assertEqual(len(snap["subagents"]), 1)
            self.assertEqual(snap["subagents"][0]["id"], "child_1")

            # Drilling into the subagent returns parent return-navigation metadata
            snap_child = store.collect_snapshot("child_1")
            self.assertEqual(snap_child["parentConversationId"], "parent_1")
            self.assertEqual(snap_child["parentTitle"], "父会话")

            settings.update_ui_preferences({"includeSubagents": False, "dailyBudgetCny": 25.5})
            snap_main_only = store.collect_snapshot("parent_1")
            self.assertAlmostEqual(snap_main_only["sessionCostCny"], snap_main_only["mainSessionCostCny"], places=3)
            self.assertAlmostEqual(snap_main_only["subagentCostCny"], 10.0, places=3)
            self.assertEqual(snap_main_only["uiPreferences"]["dailyBudgetCny"], 25.5)

    def test_period_totals_active_sync_running_flag_and_hook_status(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat = PricingCatalog(root / "pricing.json", root / "online.json")
            settings = SettingsStore(root / "settings.json")
            active_hint = root / ".active_conv.json"
            cat.save_override({
                "usdToCny": 10.0,
                "customRate": True,
                "modelKey": "gemini-test",
                "inputPerM": 1.0,
                "cacheReadPerM": 0.0,
                "outputPerM": 0.0,
            })

            now = time.time()
            now_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now))
            two_days_ago_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 86400 * 2))
            conv_dir = root / "brain" / "conv_p" / ".system_generated" / "logs"
            conv_dir.mkdir(parents=True)
            tx = conv_dir / "transcript.jsonl"
            tx.write_text(
                "\n".join([
                    json.dumps({"type": "USER_INPUT", "source": "USER_EXPLICIT", "step_index": 0, "content": "周期统计", "created_at": now_utc}),
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-test", "input_tokens": 100_000, "cache_read_tokens": 0, "output_tokens": 0, "status": "DONE", "created_at": two_days_ago_utc}),
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-test", "input_tokens": 100_000, "cache_read_tokens": 0, "output_tokens": 0, "status": "DONE", "created_at": now_utc}),
                ]) + "\n",
                encoding="utf-8",
            )
            self._init_db(
                root / "conversation_summaries.db",
                [("conv_p", "周期统计", "CASCADE_RUN_STATUS_RUNNING", 1, now_utc, 0, 0, "")],
            )
            active_hint.write_text(
                json.dumps({"conversationId": "conv_p", "userStepIdx": 0, "userTs": now, "updatedAt": now}),
                encoding="utf-8",
            )

            store = TelemetryStore(root, cat, settings, active_conv_path=active_hint)
            snap1 = store.collect_snapshot("conv_p", stats_range="7d")
            self.assertAlmostEqual(snap1["todayCostCny"], 1.0, places=3)
            self.assertEqual(snap1["periodStats"]["range"], "7d")
            self.assertEqual(len(snap1["periodStats"]["dailyTrend"]), 7)
            self.assertAlmostEqual(snap1["periodStats"]["costCny"], 2.0, places=3)
            self.assertTrue(snap1["conversations"][0]["isRunning"])
            self.assertTrue(snap1["hookStatus"]["active"])

            # Immediately appending a new step to the active conversation invalidates todayCostCny without waiting 5s
            with tx.open("a", encoding="utf-8") as fp:
                fp.write(
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-test", "input_tokens": 200_000, "cache_read_tokens": 0, "output_tokens": 0, "status": "DONE", "created_at": now_utc}) + "\n"
                )
            os.utime(tx, (now + 2, now + 2))
            snap2 = store.collect_snapshot("conv_p", stats_range="month")
            self.assertAlmostEqual(snap2["todayCostCny"], 3.0, places=3)
            self.assertEqual(snap2["periodStats"]["range"], "month")
            self.assertGreaterEqual(len(snap2["periodStats"]["dailyTrend"]), 1)

            # Subagent transcript update immediately updates todayCostCny without waiting 5s
            child_dir = root / "brain" / "child_p" / ".system_generated" / "logs"
            child_dir.mkdir(parents=True)
            child_tx = child_dir / "transcript.jsonl"
            child_tx.write_text(
                json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-test", "input_tokens": 50_000, "cache_read_tokens": 0, "output_tokens": 0, "status": "DONE", "created_at": now_utc}) + "\n",
                encoding="utf-8",
            )
            os.utime(child_tx, (now + 3, now + 3))
            snap3 = store.collect_snapshot("conv_p", stats_range="today")
            self.assertAlmostEqual(snap3["todayCostCny"], 3.5, places=3)
            self.assertIn("pricing", snap3["modelBreakdown"][0])
            self.assertEqual(snap3["modelBreakdown"][0]["pricing"]["inputPerM"], 1.0)
            self.assertEqual(snap3["modelBreakdown"][0]["pricing"]["source"], "local")

    def test_auto_follow_tracks_fresh_transcript_and_hook_hint_ahead_of_stale_db(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat = PricingCatalog(root / "pricing.json", root / "online.json")
            settings = SettingsStore(root / "settings.json")
            active_hint = root / ".active_conv.json"

            now = time.time()
            old_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 600))
            mid_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 120))
            fresh_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 2))

            brain = root / "brain"
            for cid in ("conv_a", "conv_b"):
                (brain / cid / ".system_generated" / "logs").mkdir(parents=True)

            tx_a = brain / "conv_a" / ".system_generated" / "logs" / "transcript.jsonl"
            tx_a.write_text(
                json.dumps({"type": "USER_INPUT", "source": "USER_EXPLICIT", "step_index": 0, "content": "会话A", "created_at": mid_utc}) + "\n",
                encoding="utf-8",
            )
            tx_b = brain / "conv_b" / ".system_generated" / "logs" / "transcript.jsonl"
            tx_b.write_text(
                json.dumps({"type": "USER_INPUT", "source": "USER_EXPLICIT", "step_index": 0, "content": "会话B", "created_at": fresh_utc}) + "\n",
                encoding="utf-8",
            )
            os.utime(tx_a, (now - 120, now - 120))
            os.utime(tx_b, (now - 1, now - 1))

            # SQLite still reports conv_b as stale (old_utc < mid_utc)
            self._init_db(
                root / "conversation_summaries.db",
                [
                    ("conv_a", "会话A", "CASCADE_RUN_STATUS_IDLE", 0, mid_utc, 0, 0, ""),
                    ("conv_b", "会话B", "CASCADE_RUN_STATUS_IDLE", 0, old_utc, 0, 0, ""),
                ],
            )
            store = TelemetryStore(root, cat, settings, active_conv_path=active_hint)
            # Even with stale DB and no hint yet, fresh transcript USER_EXPLICIT makes conv_b win immediately
            snap = store.collect_snapshot()
            self.assertEqual(snap["conversationId"], "conv_b")

            # Hook active hint pushes conv_a to #1 immediately when user sends a new turn there
            active_hint.write_text(
                json.dumps({"conversationId": "conv_a", "userStepIdx": 1, "userTs": now + 1.0, "updatedAt": now + 1.0}),
                encoding="utf-8",
            )
            snap_hint = store.collect_snapshot()
            self.assertEqual(snap_hint["conversationId"], "conv_a")


if __name__ == "__main__":
    unittest.main()
