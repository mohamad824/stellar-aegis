#!/usr/bin/env python3
"""Replay attacks: exact receipt replay, payment-id conflict,
idempotency-key reuse for a second payment. All must be rejected."""
from _harness import NOW, Suite, clone, formats, make_bundle, make_receipt

s = Suite("replay-attack")
r1 = make_receipt()
good = make_bundle([r1])
s.check("baseline bundle verifies",
        formats.verify_bundle(good, NOW)["status"] == "VERIFIED")

replay = make_bundle([r1, clone(r1)])
v = formats.verify_bundle(replay, NOW)
s.check("exact receipt replay rejected",
        v["status"] == "INVALID" and any("replay" in e for e in v["errors"]),
        str(v["errors"]))

conflict = make_receipt(amount="9.0000000", idempotencyKey="adv-2",
                        transactionHash="a" * 64)
v = formats.verify_bundle(make_bundle([r1, conflict]), NOW)
s.check("same paymentId, different receipt rejected",
        v["status"] == "INVALID"
        and any("payment id" in e for e in v["errors"]), str(v["errors"]))

reuse = make_receipt(paymentId="pay-0002", transactionHash="b" * 64)
v = formats.verify_bundle(make_bundle([r1, reuse]), NOW)
s.check("sender+idempotencyKey reused for second payment rejected",
        v["status"] == "INVALID"
        and any("idempotency" in e for e in v["errors"]), str(v["errors"]))
raise SystemExit(s.finish())
