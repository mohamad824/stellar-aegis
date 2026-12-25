#!/usr/bin/env python3
"""Split-brain / forked history: two internally consistent bundles
diverging after a shared prefix. Each verifies alone (that is the
honest limit); against the externally anchored head of the true
history, the fork must be rejected."""
from _harness import NOW, Suite, formats, make_bundle, make_receipt

s = Suite("split-brain")
shared = make_receipt()
true_next = make_receipt(paymentId="pay-true", idempotencyKey="adv-t",
                         transactionHash="d" * 64)
fork_next = make_receipt(paymentId="pay-fork", idempotencyKey="adv-f",
                         transactionHash="e" * 64, amount="500.0000000")
true_bundle = make_bundle([shared, true_next])
fork_bundle = make_bundle([shared, fork_next])

s.check("true history verifies against its anchored head",
        formats.verify_bundle(true_bundle, NOW,
                              expected_head=true_bundle["headDigest"],
                              expected_count=2)["status"] == "VERIFIED")
s.check("fork is internally consistent (limit stated, not hidden)",
        formats.verify_bundle(fork_bundle, NOW)["status"] == "VERIFIED")
v = formats.verify_bundle(fork_bundle, NOW,
                          expected_head=true_bundle["headDigest"],
                          expected_count=2)
s.check("fork rejected against anchored head of true history",
        v["status"] == "INVALID"
        and any("anchored" in e for e in v["errors"]), str(v["errors"]))

tampered = make_bundle([shared, true_next])
tampered["receipts"][1]["prevDigest"] = "0" * 64
v = formats.verify_bundle(tampered, NOW)
s.check("broken prevDigest linkage rejected",
        v["status"] == "INVALID", str(v["errors"]))
raise SystemExit(s.finish())
