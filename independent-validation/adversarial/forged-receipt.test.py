#!/usr/bin/env python3
"""Forged receipt / certificate: tampered fields, resealed digest
with a false VERIFIED claim, type confusion, unsigned certificate,
self-embedded issuer key, tampered signed certificate."""
from _harness import (NOW, Suite, clone, formats, load_fixture,
                      make_bundle, make_receipt)

s = Suite("forged-receipt")
r = make_receipt()
tampered = clone(r)
tampered["amount"] = "500.0000000"
ok, detail = formats.verify_receipt(tampered)
s.check("tampered amount (digest not recomputed) rejected", not ok, detail)

false_claim = make_receipt(status="VERIFIED", transactionHash=None,
                           operationIndex=None, ledger=None,
                           ledgerVerificationResult="unproven")
ok, detail = formats.verify_receipt(false_claim)
s.check("resealed VERIFIED without ledger proof rejected", not ok, detail)

unknown_proven = make_receipt(status="UNKNOWN")
ok, detail = formats.verify_receipt(unknown_proven)
s.check("UNKNOWN claiming proven settlement rejected", not ok, detail)

confused = clone(r)
confused["issuedAtMs"] = str(confused["issuedAtMs"])
confused["integrityDigest"] = formats.receipt_digest(
    {**confused, "issuedAtMs": r["issuedAtMs"]})
ok, detail = formats.verify_receipt(confused)
s.check("type-confused timestamp rejected", not ok, detail)

fixture = load_fixture("sample-certificate.json")
cert, trusted = fixture["certificate"], fixture["trustedIssuers"]
s.check("main-implementation certificate verifies cross-language",
        formats.verify_certificate(cert, trusted, NOW)["result"] == "VERIFIED")

unsigned = {k: v for k, v in cert.items() if k != "signature"}
v = formats.verify_certificate(unsigned, trusted, NOW)
s.check("unsigned certificate rejected (digest is not a signature)",
        v["result"] == "INVALID"
        and "UNSIGNED" in v["reasons"][0], str(v["reasons"]))

v = formats.verify_certificate(cert, {}, NOW)
s.check("self-embedded key without pinned trust rejected",
        v["result"] == "INVALID"
        and v["reasons"] == ["TRUSTED_ISSUER_NOT_CONFIGURED"],
        str(v["reasons"]))

forged = clone(cert)
forged["amount"] = "500.0000000"
v = formats.verify_certificate(forged, trusted, NOW)
s.check("tampered signed certificate rejected",
        v["result"] == "INVALID", str(v["reasons"]))

bundle = make_bundle([r])
bundle["receipts"][0]["receipt"]["destination"] = \
    "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
v = formats.verify_bundle(bundle, NOW)
s.check("destination swapped inside bundle rejected",
        v["status"] == "INVALID", str(v["errors"]))
raise SystemExit(s.finish())
