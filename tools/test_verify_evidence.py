#!/usr/bin/env python3
"""Tests for tools/verify_evidence.py against the shipped sample bundle.

Run: python3 -m unittest tools.test_verify_evidence  (from repo root)
 or: python3 tools/test_verify_evidence.py
The sample bundle was exported 2026-12-24 with a 10-minute freshness
window, so integrity is checked at its export time (--now-ms) and the
default-time run is asserted EXPIRED-but-intact, never silently fresh.
"""
import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SAMPLE = ROOT / "docs" / "sample-evidence-bundle.json"
sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_evidence as ve  # noqa: E402


def load_sample():
    return json.loads(SAMPLE.read_text(encoding="utf-8"))


class SampleBundleTest(unittest.TestCase):
    def setUp(self):
        self.doc = load_sample()
        self.exported = self.doc["exportedAtMs"]

    def test_sample_verifies_at_export_time(self):
        result = ve.verify(self.doc, now_ms=self.exported,
                           expected_head=self.doc["headDigest"],
                           expected_count=1)
        self.assertEqual(result["status"], "VERIFIED", result["errors"])
        self.assertEqual(result["headHash"], self.doc["headDigest"])
        self.assertEqual(result["count"], 1)

    def test_sample_is_expired_not_invalid_after_freshness_window(self):
        result = ve.verify(self.doc, now_ms=self.exported + 10 * 60 * 1000 + 1)
        self.assertEqual(result["status"], "EXPIRED")
        self.assertEqual(result["errors"], [])

    def test_tampered_amount_rejected(self):
        doc = copy.deepcopy(self.doc)
        doc["receipts"][0]["receipt"]["amount"] = "500.0000000"
        result = ve.verify(doc, now_ms=self.exported)
        self.assertEqual(result["status"], "INVALID")
        self.assertTrue(any("digest mismatch" in e for e in result["errors"]))

    def test_tampered_chain_digest_rejected(self):
        doc = copy.deepcopy(self.doc)
        doc["receipts"][0]["chainDigest"] = "0" * 64
        result = ve.verify(doc, now_ms=self.exported)
        self.assertEqual(result["status"], "INVALID")

    def test_wrong_anchored_head_rejected(self):
        result = ve.verify(self.doc, now_ms=self.exported,
                           expected_head="f" * 64)
        self.assertEqual(result["status"], "INVALID")

    def test_truncated_bundle_incomplete(self):
        result = ve.verify(self.doc, now_ms=self.exported, expected_count=2)
        self.assertEqual(result["status"], "INCOMPLETE")

    def test_cli_exit_codes(self):
        ok = subprocess.run(
            [sys.executable, str(ROOT / "tools" / "verify_evidence.py"),
             str(SAMPLE), "--now-ms", str(self.exported),
             "--expected-head", self.doc["headDigest"]],
            capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
        self.assertIn("VERIFIED", ok.stdout)
        with tempfile.NamedTemporaryFile(
                "w", suffix=".json", delete=False) as fh:
            doc = copy.deepcopy(self.doc)
            doc["receipts"][0]["receipt"]["destination"] = "G" + "A" * 55
            json.dump(doc, fh)
            tampered_path = fh.name
        bad = subprocess.run(
            [sys.executable, str(ROOT / "tools" / "verify_evidence.py"),
             tampered_path, "--now-ms", str(self.exported)],
            capture_output=True, text=True)
        self.assertEqual(bad.returncode, 1, bad.stdout + bad.stderr)
        self.assertIn("INVALID", bad.stdout)


if __name__ == "__main__":
    unittest.main()
