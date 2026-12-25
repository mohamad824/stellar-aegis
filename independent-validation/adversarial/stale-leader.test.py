#!/usr/bin/env python3
"""Stale evidence / stale leader output: expired freshness window,
evidence fetched after issuance, future timestamps, reordered
issuance. None may verify as fresh truth."""
from _harness import NOW, Suite, formats, make_bundle, make_receipt

s = Suite("stale-leader")
old = make_receipt(issuedAtMs=NOW - 3_600_000,
                   evidenceFetchedAtMs=NOW - 3_601_000,
                   evidenceFreshnessMs=600_000)
v = formats.verify_bundle(make_bundle([old]), NOW)
s.check("evidence past its freshness window is EXPIRED, not VERIFIED",
        v["status"] == "EXPIRED", str(v["errors"]))

backwards = make_receipt(evidenceFetchedAtMs=NOW)
ok, detail = formats.verify_receipt(backwards)
s.check("evidence fetched after issuance rejected", not ok, detail)

stale_at_issue = make_receipt(evidenceFetchedAtMs=NOW - 900_000)
ok, detail = formats.verify_receipt(stale_at_issue)
s.check("evidence already stale at issuance rejected", not ok, detail)

future = make_receipt(issuedAtMs=NOW + 3_600_000,
                      evidenceFetchedAtMs=NOW + 3_599_000)
v = formats.verify_bundle(make_bundle([future],
                                      exported_at_ms=NOW + 3_600_000), NOW)
s.check("future-dated receipt rejected", v["status"] == "INVALID",
        str(v["errors"]))

a = make_receipt()
b = make_receipt(paymentId="pay-0002", idempotencyKey="adv-2",
                 transactionHash="c" * 64, issuedAtMs=NOW - 5000,
                 evidenceFetchedAtMs=NOW - 6000)
v = formats.verify_bundle(make_bundle([a, b]), NOW)
s.check("issuance going backwards (reordered) rejected",
        v["status"] == "INVALID"
        and any("backwards" in e for e in v["errors"]), str(v["errors"]))
raise SystemExit(s.finish())
