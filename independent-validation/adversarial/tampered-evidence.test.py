"""Tampered/incomplete/expired evidence + report integrity."""
from _harness import Suite, formats, make_receipt, make_bundle, clone, NOW
s = Suite("tampered-evidence")
r1 = make_receipt(); r2 = make_receipt(paymentId="pay-0002", idempotencyKey="adv-2",
    transactionHash="2" * 64, issuedAtMs=NOW - 500)
bundle = make_bundle([r1, r2])
s.check("baseline bundle verifies", formats.verify_bundle(bundle, NOW, expected_head=bundle["headDigest"])["ok"])
t = clone(bundle); t["receipts"][0]["receipt"]["amount"] = "999.0000000"
s.check("tampered amount rejected", not formats.verify_bundle(t, NOW)["ok"])
inc = clone(bundle); inc["receipts"] = inc["receipts"][:1]
s.check("truncated evidence not VERIFIED", formats.verify_bundle(inc, NOW, expected_count=2)["status"] == "INCOMPLETE")
s.check("evidence past freshness is EXPIRED", formats.verify_bundle(bundle, NOW + 10**9)["status"] == "EXPIRED")
rep = formats.seal_report({"commit": "abc", "ranAtUtc": "x", "environment": {}, "results": {},
                           "validation": "operator-run", "generatedAtMs": NOW})
s.check("sealed report verifies", formats.verify_report(rep, NOW)["ok"])
rep2 = clone(rep); rep2["results"] = {"ok": True}
s.check("altered report rejected", not formats.verify_report(rep2, NOW)["ok"])
s.check("stale report is EXPIRED", formats.verify_report(rep, NOW + 10**9, max_age_ms=1000)["status"] == "EXPIRED")
raise SystemExit(s.finish())
