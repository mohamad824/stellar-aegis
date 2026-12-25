#!/usr/bin/env python3
"""Duplicate settlement: one ledger operation proving two payments,
and a truncated/extended bundle against an anchored count."""
from _harness import NOW, Suite, formats, make_bundle, make_receipt

s = Suite("duplicate-settlement")
r1 = make_receipt()
r2 = make_receipt(paymentId="pay-0002", idempotencyKey="adv-2")
v = formats.verify_bundle(make_bundle([r1, r2]), NOW)
s.check("same txHash+operationIndex for two payments rejected",
        v["status"] == "INVALID"
        and any("one ledger operation" in e for e in v["errors"]),
        str(v["errors"]))

r3 = make_receipt(paymentId="pay-0003", idempotencyKey="adv-3",
                  operationIndex=1)
two = make_bundle([r1, r3])
s.check("distinct operations in one tx verify",
        formats.verify_bundle(two, NOW)["status"] == "VERIFIED")
v = formats.verify_bundle(make_bundle([r1]), NOW, expected_count=2)
s.check("truncated bundle vs anchored count is INCOMPLETE",
        v["status"] == "INCOMPLETE", str(v["errors"]))
v = formats.verify_bundle(two, NOW, expected_count=1)
s.check("extended bundle vs anchored count rejected",
        v["status"] == "INVALID", str(v["errors"]))
raise SystemExit(s.finish())
