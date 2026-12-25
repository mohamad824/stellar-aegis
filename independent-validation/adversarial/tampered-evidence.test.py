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
import sys
sys.path.insert(0, str(__import__("pathlib").Path(__file__).resolve().parent.parent / "tools"))
import report_signer
SEED = bytes(range(32)); ATTACKER = bytes(range(32, 64))
PUB = report_signer.public_key_hex(SEED)
PINNED = {"operator": PUB}
def seal(doc, seed=SEED, issuer="operator"):
    return formats.seal_report(doc, issuer_id=issuer,
        public_key_hex=report_signer.public_key_hex(seed),
        sign_fn=lambda m: report_signer.sign(seed, m))
base = {"commit": "abc", "ranAtUtc": "x", "environment": {},
        "results": {"tests": {"ok": True, "adversarial": [{"exitCode": 0}]}},
        "validation": "operator-run", "generatedAtMs": NOW}
rep = seal(clone(base))
s.check("signed sealed report verifies with pinned issuer",
        formats.verify_report(rep, NOW, trusted_issuers=PINNED)["ok"])
s.check("unsigned/unpinned report rejected",
        not formats.verify_report(rep, NOW)["ok"])
rep2 = clone(rep); rep2["results"] = {"ok": True}
s.check("altered report rejected",
        not formats.verify_report(rep2, NOW, trusted_issuers=PINNED)["ok"])
# Attack: alter results, recompute digest, re-seal with attacker key.
forged = clone(base); forged["results"] = {"tests": {"ok": True}}
forged = seal(forged, seed=ATTACKER)
s.check("altered report re-sealed with other key rejected (not pinned)",
        not formats.verify_report(forged, NOW, trusted_issuers=PINNED)["ok"])
# Attack: keep pinned issuerId/publicKeyHex, sign with attacker key.
forged2 = clone(forged)
forged2["signature"]["publicKeyHex"] = PUB
s.check("forged signature under pinned key rejected",
        not formats.verify_report(forged2, NOW, trusted_issuers=PINNED)["ok"])
# All results must PASS even when correctly signed by pinned issuer.
failing = clone(base)
failing["results"] = {"tests": {"ok": False, "adversarial": [{"exitCode": 1}]}}
s.check("signed report with FAIL results rejected",
        not formats.verify_report(seal(failing), NOW, trusted_issuers=PINNED)["ok"])
empty = clone(base); empty["results"] = {}
s.check("signed report with empty results rejected",
        not formats.verify_report(seal(empty), NOW, trusted_issuers=PINNED)["ok"])
s.check("stale report is EXPIRED",
        formats.verify_report(rep, NOW + 10**9, max_age_ms=1000,
                              trusted_issuers=PINNED)["status"] == "EXPIRED")

# Stable identity: pinned registry entry with validity windows.
# Signature = integrity/origin relative to the key, NOT truth of claims.
REG = {"operator": {"publicKeyHex": PUB, "notBeforeMs": NOW - 10_000,
                    "notAfterMs": None, "revokedAtMs": None,
                    "compromisedSinceMs": None}}
s.check("stable pinned registry entry verifies",
        formats.verify_report(rep, NOW, trusted_issuers=REG)["ok"])
rot = clone(REG); rot["operator"]["notAfterMs"] = NOW - 1
s.check("old key after rotation boundary rejected",
        not formats.verify_report(rep, NOW, trusted_issuers=rot)["ok"])
pre = clone(base); pre["generatedAtMs"] = NOW - 5_000
s.check("pre-rotation report still verifies after rotation",
        formats.verify_report(seal(pre), NOW, trusted_issuers=rot)["ok"])
rev = clone(REG); rev["operator"]["revokedAtMs"] = NOW - 1
rev["operator"]["compromisedSinceMs"] = NOW - 1
s.check("report inside compromise window rejected (revoked)",
        not formats.verify_report(rep, NOW, trusted_issuers=rev)["ok"])
s.check("pre-compromise report still verifies",
        formats.verify_report(seal(pre), NOW, trusted_issuers=rev)["ok"])
future = clone(REG); future["operator"]["notBeforeMs"] = NOW + 1
s.check("key used before its validity start rejected",
        not formats.verify_report(rep, NOW, trusted_issuers=future)["ok"])
raise SystemExit(s.finish())
