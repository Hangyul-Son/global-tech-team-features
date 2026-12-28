"""Deterministic source-label and failure-retention checks (no network)."""
import copy
import datetime as dt
import importlib.util
import json
import pathlib
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("property_trends_under_test", ROOT / "scripts" / "property_trends.py")
trends = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trends)
ESTATE = {"id": "fixture", "estate": "Fixture", "neighborhood": "Fixture", "source": "https://example.invalid/estate"}


def chart(labels, prices=None, volumes=None):
    prices = prices if prices is not None else [100] * len(labels)
    volumes = volumes if volumes is not None else [20] * len(labels)
    labels_js = "\n".join("labels_estate_deal_q_1.push('%s')" % label for label in labels)
    datasets = ",".join("{label: '%s', data: %s}" % (name, json.dumps(values)) for name, values in [("AVG Price", prices), ("Volume", volumes), ("All HK", [120] * len(labels))])
    return (labels_js + "\nconst data_estate_deal_q_1 = { datasets: [" + datasets + "]};\nconst marketEvents_estate_deal_q_1 = [];").encode()


class Response:
    headers = {"Date": "Mon, 28 Dec 2026 01:00:00 GMT"}
    def __init__(self, raw): self.raw = raw
    def read(self): return self.raw
    def __enter__(self): return self
    def __exit__(self, *args): return False


class SourcePeriodTests(unittest.TestCase):
    def setUp(self):
        self.today = patch.object(trends, "TODAY", dt.date(2026, 12, 28))
        self.now = patch.object(trends, "NOW", dt.datetime(2026, 12, 28, 9, 0, tzinfo=dt.timezone(dt.timedelta(hours=8))))
        self.today.start(); self.now.start()
        self.addCleanup(self.today.stop); self.addCleanup(self.now.stop)

    def fetched(self, labels, prices=None, volumes=None):
        with patch.object(trends.urllib.request, "urlopen", return_value=Response(chart(labels, prices, volumes))):
            return trends.get_estate(ESTATE)

    def test_literal_source_labels_and_unknown_boundaries(self):
        rows = trends.extract_series(chart(["2021-08", "2026-08"]).decode())
        self.assertEqual([r["period"] for r in rows], ["2021-08", "2026-08"])
        for row in rows:
            self.assertEqual(row["period"], row["sourceLabel"])
            self.assertIsNone(row["periodStart"]); self.assertIsNone(row["periodEnd"])
            self.assertEqual(row["calendarWindowBoundaries"], "unverified")
            self.assertNotIn("quarter", row)

    def test_exact_month_five_year_comparison(self):
        result = self.fetched(["2021-08", "2021-09", "2026-09", "2026-12"], [10, 100, 120, 999])
        self.assertEqual(result["fiveYearChangeStart"], "2021-09")
        self.assertEqual(result["fiveYearChangeEnd"], "2026-09")
        self.assertEqual(result["fiveYearChangePct"], 20)
        self.assertTrue(result["fiveYearComparisonReliable"])

    def test_nearby_month_is_not_substituted(self):
        result = self.fetched(["2021-08", "2026-09"], [100, 120])
        self.assertIsNone(result["fiveYearChangeStart"])
        self.assertIsNone(result["fiveYearChangePct"])
        self.assertFalse(result["fiveYearComparisonReliable"])

    def test_zero_and_null_endpoint_prices_withheld(self):
        for prices in ([0, 120], [None, 120], [100, 0], [100, None]):
            with self.subTest(prices=prices):
                result = self.fetched(["2021-09", "2026-09"], prices)
                self.assertIsNone(result["fiveYearChangePct"])
                self.assertFalse(result["fiveYearComparisonReliable"])

    def test_weak_or_unknown_endpoint_count_withheld(self):
        for counts in ([9, 20], [20, 9], [None, 20], [20, None]):
            with self.subTest(counts=counts):
                result = self.fetched(["2021-09", "2026-09"], [100, 120], counts)
                self.assertIsNone(result["fiveYearChangePct"])
                self.assertFalse(result["fiveYearComparisonReliable"])
                self.assertEqual(result["fiveYearChangeRawPct"], 20)

    def test_current_month_partial_excluded_from_end(self):
        result = self.fetched(["2021-09", "2021-12", "2026-09", "2026-12"], [100, 100, 120, 300])
        self.assertTrue(result["rows"][-1]["partial"])
        self.assertEqual(result["latestCompletedPeriod"], "2026-09")
        self.assertEqual(result["latestNonPartialSourceLabel"], "2026-09")
        self.assertEqual(result["fiveYearChangePct"], 20)
        only_partial = self.fetched(["2026-12"], [300])
        self.assertIsNone(only_partial["latestCompletedPeriod"])
        self.assertIsNone(only_partial["fiveYearChangePct"])

    def test_failure_retains_observations_and_success_date(self):
        prior = self.fetched(["2021-09", "2026-09"], [100, 120])
        prior.update(retrievedAt="2026-11-02T00:00:00Z", lastSuccessfulAt="2026-11-02T00:00:00Z")
        untouched = copy.deepcopy(prior)
        with patch.object(trends, "get_estate", side_effect=OSError("HTTP Error 403: Forbidden")):
            result = trends.refresh_trends([ESTATE], {"estates": [prior]})
        kept = result["estates"][0]
        self.assertEqual(kept["rows"], untouched["rows"])
        self.assertEqual(kept["retrievedAt"], untouched["retrievedAt"])
        self.assertEqual(kept["lastSuccessfulAt"], untouched["lastSuccessfulAt"])
        self.assertEqual(kept["fetchStatus"], "retained_after_fetch_failure")
        self.assertEqual(len(result["errors"]), 1)
        self.assertEqual(prior, untouched)

    def test_mismatched_arrays_rejected(self):
        with self.assertRaisesRegex(ValueError, "Mismatched"):
            trends.extract_series(chart(["2021-09", "2026-09"], [100]).decode())


if __name__ == "__main__":
    unittest.main()
