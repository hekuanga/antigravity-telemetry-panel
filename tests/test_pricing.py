"""Offline standard-library unit tests for telemetry.pricing.PricingCatalog and tier cost calculation."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any


REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from telemetry import pricing  # noqa: E402


class TierAndKeyHelperTests(unittest.TestCase):
    def test_calc_cost_usd_selects_highest_matching_tier_above_threshold(self) -> None:
        cfg = {
            "input_per_m": 1.5,
            "cache_read_per_m": 0.15,
            "output_per_m": 7.5,
            "tiers": [
                {"threshold": 200000, "input_per_m": 3.0, "cache_read_per_m": 0.3, "output_per_m": 15.0},
                {"threshold": 500000, "input_per_m": 6.0, "cache_read_per_m": 0.6, "output_per_m": 20.0},
            ],
        }
        usd_base, th_base = pricing.calc_cost_usd(100_000, 100_000, 10_000, cfg)
        self.assertEqual(th_base, 0)
        self.assertAlmostEqual(usd_base, 0.24, places=6)

        usd_200k, th_200k = pricing.calc_cost_usd(150_000, 100_000, 10_000, cfg)
        self.assertEqual(th_200k, 200000)
        self.assertAlmostEqual(usd_200k, (150_000 * 3.0 + 100_000 * 0.3 + 10_000 * 15.0) / 1_000_000, places=6)

        usd_500k, th_500k = pricing.calc_cost_usd(100_000, 450_000, 1_000, cfg)
        self.assertEqual(th_500k, 500000)
        self.assertAlmostEqual(usd_500k, (100_000 * 6.0 + 450_000 * 0.6 + 1_000 * 20.0) / 1_000_000, places=6)

    def test_extract_tiers_supports_legacy_above_200k(self) -> None:
        tiers = pricing.extract_tiers({
            "input_per_m": 2.0,
            "above_200k": {"threshold": 200000, "input_per_m": 4.0, "cache_read_per_m": 0.4, "output_per_m": 18.0},
        })
        self.assertEqual(len(tiers), 1)
        self.assertEqual(tiers[0]["threshold"], 200000)
        self.assertEqual(tiers[0]["input_per_m"], 4.0)


class PricingCatalogTests(unittest.TestCase):
    def _make_catalog(
        self,
        tmp_dir: Path,
        *,
        local_data: dict[str, Any] | None = None,
        online_data: dict[str, Any] | None = None,
        fetcher=None,
    ) -> pricing.PricingCatalog:
        p_path = tmp_dir / "pricing.json"
        o_path = tmp_dir / "online_prices.json"
        if local_data is not None:
            p_path.write_text(json.dumps(local_data), encoding="utf-8")
        if online_data is not None:
            o_path.write_text(json.dumps(online_data), encoding="utf-8")
        return pricing.PricingCatalog(p_path, o_path, fetcher=fetcher)

    def test_resolution_priority_canonical_and_fx_rates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            cat = self._make_catalog(
                tdir,
                local_data={
                    "usd_to_cny": 7.12,
                    "usd_to_cny_custom": False,
                    "default": {"input_per_m": 1.0, "cache_read_per_m": 0.1, "output_per_m": 8.0},
                    "models": {
                        "claude-sonnet-4.5": {
                            "input_per_m": 3.0,
                            "cache_read_per_m": 0.3,
                            "output_per_m": 15.0,
                            "provider_name": "Anthropic（官方）",
                        }
                    },
                },
                online_data={
                    "usdToCny": 7.28,
                    "models": {
                        "claude-sonnet-4.5": {"input_per_m": 9.9, "cache_read_per_m": 0.9, "output_per_m": 99.0},
                        "gemini-2.5-pro": {"input_per_m": 1.25, "cache_read_per_m": 0.125, "output_per_m": 10.0},
                    },
                },
            )
            # Local beats online, canonical dash/dot & effort suffix match
            r_claude = cat.resolve("anthropic/claude-sonnet-4-5-thinking")
            self.assertEqual(r_claude["source"], "local")
            self.assertEqual(r_claude["input_per_m"], 3.0)
            self.assertTrue(r_claude["provider_official"])
            self.assertEqual(r_claude["provider_name"], "Anthropic")

            # Online fallback when not in local
            r_gem = cat.resolve("gemini-2.5-pro-high")
            self.assertEqual(r_gem["source"], "online")
            self.assertEqual(r_gem["matchedKey"], "gemini-2.5-pro")

            # Default fallback when unknown
            r_unk = cat.resolve("nonexistent-model-xyz")
            self.assertEqual(r_unk["source"], "default")
            self.assertEqual(r_unk["input_per_m"], 1.0)

            # Online FX beats non-custom local rate; explicit custom save overrides it
            self.assertEqual(cat.resolve_usd_to_cny(), (7.28, "online"))
            sig_before = cat.signatures()
            cat.save_override({
                "usdToCny": 6.88,
                "customRate": True,
                "modelKey": "gemini-2.5-pro",
                "inputPerM": 1.4,
                "cacheReadPerM": 0.14,
                "outputPerM": 11.0,
                "providerName": "Google AI Studio",
                "providerOfficial": True,
            })
            self.assertNotEqual(cat.signatures(), sig_before)
            self.assertEqual(cat.resolve_usd_to_cny(), (6.88, "custom"))
            self.assertEqual(cat.resolve("gemini-2.5-pro")["source"], "local")

    def test_sync_online_providers_tiers_and_failure_preservation(self) -> None:
        responses = {
            pricing.FX_PRIMARY_URL: RuntimeError("primary fx down"),
            pricing.FX_FALLBACK_URL: {"rates": {"CNY": 7.05}},
            pricing.OPENROUTER_MODELS_URL: {
                "data": [
                    {
                        "id": "google/gemini-2.5-pro",
                        "context_length": 1000000,
                        "pricing": {
                            "prompt": "0.0000015",
                            "completion": "0.0000075",
                            "input_cache_read": "0.00000015",
                            "overrides": [
                                {"min_prompt_tokens": 200000, "prompt": "0.000003", "completion": "0.000015"}
                            ],
                        },
                    }
                ]
            },
            f"{pricing.OPENROUTER_MODELS_URL}/google/gemini-2.5-pro/endpoints": {
                "data": {
                    "endpoints": [
                        {
                            "provider_name": "Together",
                            "tag": "together",
                            "context_length": 1000000,
                            "pricing": {"prompt": "0.000002", "completion": "0.000008", "input_cache_read": "0"},
                        },
                        {
                            "provider_name": "Google AI Studio",
                            "tag": "google-ai-studio",
                            "context_length": 1000000,
                            "pricing": {
                                "prompt": "0.0000015",
                                "completion": "0.0000075",
                                "input_cache_read": "0.00000015",
                            },
                        },
                    ]
                }
            },
            pricing.LITELLM_PRICES_URL: {
                "gemini-2.5-pro": {
                    "input_cost_per_token": 0.00000125,
                    "output_cost_per_token": 0.00001,
                    "cache_read_input_token_cost": 0.000000125,
                    "litellm_provider": "gemini",
                    "max_input_tokens": 1048576,
                }
            },
        }

        def fake_fetcher(url: str, _timeout: float) -> Any:
            val = responses.get(url)
            if isinstance(val, Exception):
                raise val
            if val is None:
                raise RuntimeError(f"unexpected url: {url}")
            return val

        with tempfile.TemporaryDirectory() as tmp:
            cat = self._make_catalog(Path(tmp), fetcher=fake_fetcher)
            res = cat.sync_online("gemini-2.5-pro-high")
            self.assertTrue(res["ok"])
            self.assertEqual(res["usdToCny"], 7.05)
            self.assertEqual(res["fxProvider"], "frankfurter")
            matched = res["matchedModel"]
            self.assertIsNotNone(matched)
            self.assertEqual(matched["matchedKey"], "gemini-2.5-pro")
            self.assertTrue(matched["providerOfficial"])
            # Official Google providers sort before third-party Together
            self.assertEqual(matched["providers"][-1]["label"], "Together")

            # Active tier activates > 200k prompt tokens
            _, active_payload = cat.build_active_pricing_payload("gemini-2.5-pro", 250_000)
            self.assertTrue(active_payload["tierActive"])
            self.assertEqual(active_payload["tierThreshold"], 200000)
            self.assertEqual(active_payload["inputPerM"], 3.0)

            # Subsequent total network failure preserves existing online cache
            def failing_fetcher(_url: str, _timeout: float) -> Any:
                raise RuntimeError("offline")

            cat_offline = pricing.PricingCatalog(Path(tmp) / "pricing.json", Path(tmp) / "online_prices.json", fetcher=failing_fetcher)
            fail_res = cat_offline.sync_online("gemini-2.5-pro")
            self.assertFalse(fail_res["ok"])
            self.assertEqual(cat_offline.resolve_usd_to_cny(), (7.05, "online"))
            self.assertEqual(cat_offline.resolve("gemini-2.5-pro")["source"], "online")

    def test_separate_user_override_file_delete_and_reset_rate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            builtin_path = tdir / "pricing.json"
            user_path = tdir / "pricing.local.json"
            online_path = tdir / "online_prices.json"
            builtin_path.write_text(
                json.dumps({
                    "usd_to_cny": 7.25,
                    "default": {"input_per_m": 1.0, "cache_read_per_m": 0.1, "output_per_m": 8.0},
                    "models": {
                        "gemini-4-neon": {"input_per_m": 3.0, "cache_read_per_m": 0.15, "output_per_m": 15.0},
                        "gemini-2.5-pro": {"input_per_m": 1.25, "cache_read_per_m": 0.125, "output_per_m": 10.0},
                    },
                }),
                encoding="utf-8",
            )
            online_path.write_text(
                json.dumps({
                    "usdToCny": 6.95,
                    "models": {
                        "gemini-2.5-pro": {"input_per_m": 1.1, "cache_read_per_m": 0.11, "output_per_m": 9.0},
                    },
                }),
                encoding="utf-8",
            )
            cat = pricing.PricingCatalog(builtin_path, online_path, user_pricing_path=user_path)

            # Without user override: online beats builtin for listed models, builtin serves unlisted models
            self.assertEqual(cat.resolve("gemini-2.5-pro")["source"], "online")
            self.assertEqual(cat.resolve("gemini-4-neon")["source"], "builtin")
            self.assertEqual(cat.resolve_usd_to_cny(), (6.95, "online"))

            # Save override writes only to pricing.local.json, leaving pricing.json untouched
            builtin_before = builtin_path.read_text(encoding="utf-8")
            cat.save_override({
                "modelKey": "gemini-2.5-pro",
                "inputPerM": 2.2,
                "cacheReadPerM": 0.22,
                "outputPerM": 12.0,
                "usdToCny": 6.5,
                "customRate": True,
            })
            self.assertEqual(builtin_path.read_text(encoding="utf-8"), builtin_before)
            self.assertTrue(user_path.is_file())
            self.assertEqual(cat.resolve("gemini-2.5-pro")["source"], "local")
            self.assertTrue(cat.resolve("gemini-2.5-pro")["is_user_override"])
            self.assertEqual(len(cat.list_user_overrides()), 1)
            self.assertEqual(cat.resolve_usd_to_cny(), (6.5, "custom"))

            # Delete override reverts to online; reset_custom_rate reverts to online FX
            del_res = cat.delete_override("gemini-2.5-pro")
            self.assertTrue(del_res["deleted"])
            self.assertEqual(cat.resolve("gemini-2.5-pro")["source"], "online")
            self.assertEqual(cat.list_user_overrides(), [])

            rate_res = cat.reset_custom_rate()
            self.assertEqual(rate_res["rateSource"], "online")
            self.assertEqual(cat.resolve_usd_to_cny(), (6.95, "online"))

            # Saving model override with customRate=False must not lock usd_to_cny_custom in pricing.local.json
            cat.save_override({
                "modelKey": "gemini-2.5-pro",
                "inputPerM": 1.8,
                "cacheReadPerM": 0.18,
                "outputPerM": 11.0,
                "usdToCny": 6.95,
                "customRate": False,
            })
            saved_local = json.loads(user_path.read_text(encoding="utf-8"))
            self.assertNotIn("usd_to_cny_custom", saved_local)
            self.assertNotIn("usd_to_cny", saved_local)
            self.assertEqual(cat.resolve_usd_to_cny(), (6.95, "online"))

    def test_builtin_pricing_includes_gemini_helium_alias(self) -> None:
        cat = pricing.PricingCatalog(
            REPO_ROOT / "pricing.json",
            REPO_ROOT / "__missing_online__.json",
            user_pricing_path=REPO_ROOT / "__missing_local__.json",
        )
        res = cat.resolve("gemini-helium-medium")
        self.assertEqual(res["source"], "builtin")
        self.assertEqual(res["input_per_m"], 1.5)

    def test_background_sync_retries_after_cooldown_and_resyncs_when_stale(self) -> None:
        import time

        calls = 0

        def flaky_fetcher(url: str, _timeout: float) -> Any:
            nonlocal calls
            if url == pricing.FX_PRIMARY_URL:
                calls += 1
            if calls <= 1:
                raise RuntimeError("temporary network failure")
            if url == pricing.FX_PRIMARY_URL:
                return {"rates": {"CNY": 6.91}}
            if url == pricing.OPENROUTER_MODELS_URL:
                return {"data": []}
            if url == pricing.LITELLM_PRICES_URL:
                return {}
            raise RuntimeError("unused")

        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            cat = pricing.PricingCatalog(
                tdir / "pricing.json",
                tdir / "online_prices.json",
                auto_sync_interval_s=0.15,
                auto_sync_delay_s=0.01,
                auto_sync_retry_cooldown_s=0.05,
                fetcher=flaky_fetcher,
            )
            cat.maybe_trigger_background_sync()
            time.sleep(0.05)
            # Inside retry cooldown -> should not trigger second attempt yet
            self.assertEqual(calls, 1)
            time.sleep(0.06)
            cat.maybe_trigger_background_sync()
            time.sleep(0.08)
            self.assertGreaterEqual(calls, 2)
            self.assertEqual(cat.resolve_usd_to_cny(), (6.91, "online"))

            # After interval expires, background sync triggers again
            prev_calls = calls
            time.sleep(0.16)
            cat.maybe_trigger_background_sync()
            time.sleep(0.08)
            self.assertGreater(calls, prev_calls)


if __name__ == "__main__":
    unittest.main()
