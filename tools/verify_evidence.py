#!/usr/bin/env python3
"""Independent evidence verifier for Stellar Aegis (Python, stdlib only).

Re-derives, from the exported JSON alone and with no trust in the
exporter, the same digests the JS/Rust implementations compute:

* receipt integrity digest — length-prefixed canonical fields
  (src/evidence-receipt.mjs `canonicalReceiptBytes`, rust/src/receipt.rs)
* evidence hash chain — genesis + per-entry digests binding
  network/seq/prev/receipt-digest (src/verifier.mjs, rust/src/evidence.rs)
* chain export (`stellar-aegis/chain/v1`) entry hashes
  (src/chain.mjs `chainEntryHash`)

This is read-only audit tooling. It is NOT in the payment decision
path, never signs, and — like every Aegis verifier — proves internal
consistency/tamper-evidence only. An internal receipt is NOT proof of
payment; verify each ledger hash independently on Horizon/explorer.
A fully rewritten bundle is only caught against an externally anchored
head/count (--expected-head / --expected-count).

Usage:
  python3 tools/verify_evidence.py docs/sample-evidence-bundle.json
  python3 tools/verify_evidence.py bundle.json --expected-head <hex> \
      --expected-count 1 --now-ms 1798117320323 --json

Exit codes: 0 VERIFIED, 1 INVALID/INCOMPLETE/UNVERIFIED,
3 EXPIRED (integrity ok, freshness window passed), 2 usage/IO error.
"""
import argparse
import hashlib
import json
import re
import sys
import time

HEX64 = re.compile(r"^[0-9a-f]{64}$")
RECEIPT_STATUSES = {"PROPOSED", "EXECUTED", "VERIFIED", "FAILED", "UNKNOWN"}
DISCLAIMER = ("Internal receipt/chain integrity only — NOT proof of payment. "
              "Verify each ledger hash independently on Horizon/explorer. "
              "A fully rewritten bundle is only caught against an externally "
              "anchored head/count.")


def _digest_parts(parts):
    h = hashlib.sha256()
    for part in parts:
        data = str(part).encode("utf-8")
        h.update(len(data).to_bytes(8, "big"))
        h.update(data)
    return h.hexdigest()


def receipt_digest(r):
    actions = r.get("recoveryActions") or []
    fields = [
        "stellar-aegis/payment-receipt/v1",
        r.get("paymentId"), r.get("sender"), r.get("destination"),
        r.get("asset"), r.get("amount"), r.get("memo") or "",
        r.get("idempotencyKey") or "", r.get("preflightVerdict"),
        r.get("finalGateResult"), r.get("status"),
        r.get("transactionHash") or "",
        "" if r.get("operationIndex") is None else str(r["operationIndex"]),
        "" if r.get("ledger") is None else str(r["ledger"]),
        r.get("ledgerVerificationResult"),
        str(len(actions)), *actions,
        r.get("reconciliationResult"), str(r.get("issuedAtMs")),
        str(r.get("evidenceFetchedAtMs")), str(r.get("evidenceFreshnessMs")),
    ]
    return _digest_parts("" if v is None else v for v in fields)


def genesis_digest(network):
    return _digest_parts(["stellar-aegis/evidence-chain/v1/genesis", network])


def chain_digest(network, seq, prev, receipt_dgst):
    return _digest_parts(["stellar-aegis/evidence-chain/v1/entry",
                          network, str(seq), prev, receipt_dgst])


def canonical_json(value):
    # Mirrors src/chain.mjs canonicalJson for JSON-safe values.
    # Caveat: JS number formatting for non-integers can differ from
    # Python repr; chain payloads in this repo use ints/strings/bools.
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    if isinstance(value, (int, float)):
        if isinstance(value, float) and value.is_integer():
            return str(int(value))
        return json.dumps(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    return "{" + ",".join(
        json.dumps(k, ensure_ascii=False) + ":" + canonical_json(value[k])
        for k in sorted(value)) + "}"


def verify_receipt(r):
    """Return list of errors (empty = valid). Mirrors verifyReceipt checks
    that matter for integrity; digest mismatch is the tamper signal."""
    errors = []
    if not all(r.get(k) for k in ("paymentId", "sender", "destination", "asset")):
        errors.append("receipt identity fields must be non-empty")
    if r.get("status") not in RECEIPT_STATUSES:
        errors.append("unknown receipt status")
    if r.get("idempotencyKey") == "" or r.get("transactionHash") == "":
        errors.append("receipt optional identity fields must be absent or non-empty")
    if r.get("preflightVerdict") not in ("GO", "RISKY", "WILL FAIL"):
        errors.append("receipt preflight verdict is not a known verdict")
    if r.get("finalGateResult") not in ("READY FOR HUMAN SIGNING",
                                        "DRAFT — DO NOT SIGN"):
        errors.append("receipt final gate result is not a known gate label")
    issued, fetched, fresh = (r.get("issuedAtMs"), r.get("evidenceFetchedAtMs"),
                              r.get("evidenceFreshnessMs"))
    if not all(isinstance(v, (int, float)) and v >= 0
               for v in (issued, fetched, fresh)) \
            or fetched > issued or issued - fetched > fresh:
        errors.append("receipt evidence is stale or timestamps are inconsistent")
    if r.get("status") == "VERIFIED":
        if not r.get("transactionHash") \
                or not isinstance(r.get("operationIndex"), int) \
                or not (isinstance(r.get("ledger"), int) and r["ledger"] > 0) \
                or r.get("ledgerVerificationResult") != "proven" \
                or r.get("finalGateResult") != "READY FOR HUMAN SIGNING" \
                or r.get("preflightVerdict") == "WILL FAIL":
            errors.append("VERIFIED receipt requires hash, operation index, "
                          "ledger, proven ledger verification and a passed final gate")
    elif r.get("ledgerVerificationResult") == "proven" \
            and r.get("status") in ("PROPOSED", "FAILED", "UNKNOWN"):
        errors.append("a non-verified receipt must never claim proven settlement")
    digest = r.get("integrityDigest") or ""
    if not HEX64.match(digest) or digest != receipt_digest(r):
        errors.append("receipt integrity digest mismatch (tampered or unsealed)")
    return errors


def verify_bundle(doc, now_ms, expected_head=None, expected_count=None):
    errors, warnings = [], []
    network = doc.get("network")
    entries = doc.get("receipts")
    if not network or not isinstance(entries, list):
        return {"status": "INCOMPLETE", "errors": ["bundle missing network/receipts"],
                "warnings": warnings, "count": 0, "headHash": doc.get("headDigest")}
    if not entries:
        return {"status": "INCOMPLETE", "count": 0,
                "headHash": doc.get("headDigest"),
                "errors": ["evidence contains no receipts (missing evidence)"],
                "warnings": warnings}
    if doc.get("receiptCount") != len(entries):
        errors.append(f"receiptCount {doc.get('receiptCount')} != actual "
                      f"{len(entries)} (missing/extra entries)")
    if not HEX64.match(doc.get("headDigest") or ""):
        errors.append("headDigest is not a 64-char lowercase hex SHA-256 digest")
    if expected_count is not None and len(entries) < expected_count:
        return {"status": "INCOMPLETE", "count": len(entries),
                "headHash": doc.get("headDigest"),
                "errors": [f"only {len(entries)} of expected {expected_count} "
                           "receipts present (truncated)"],
                "warnings": warnings}
    if expected_count is not None and len(entries) > expected_count:
        errors.append(f"receipt count {len(entries)} does not match externally "
                      f"anchored count {expected_count} (extra entries)")
    prev = genesis_digest(network)
    seen_digests, seen_payments, seen_operations, seen_idempotency = set(), {}, {}, {}
    expired = False
    last_issued = None
    for i, entry in enumerate(entries):
        receipt = entry.get("receipt") or {}
        if entry.get("seq") != i:
            errors.append(f"entry {i}: seq {entry.get('seq')} (missing/reordered)")
        if entry.get("prevDigest") != prev:
            errors.append(f"entry {i}: prevDigest mismatch (missing/duplicate/reordered)")
        want = chain_digest(network, i, prev, receipt.get("integrityDigest") or "")
        if entry.get("chainDigest") != want:
            errors.append(f"entry {i}: chainDigest mismatch (tampered)")
        prev = entry.get("chainDigest")
        for err in verify_receipt(receipt):
            errors.append(f"entry {i}: receipt invalid: {err}")
        digest = receipt.get("integrityDigest")
        if digest in seen_digests:
            errors.append(f"entry {i}: replay: exact receipt already registered")
        seen_digests.add(digest)
        owner = seen_payments.setdefault(receipt.get("paymentId"), digest)
        if owner != digest:
            errors.append(f"entry {i}: payment id bound to a different receipt")
        if receipt.get("transactionHash") and isinstance(receipt.get("operationIndex"), int):
            key = f"{receipt['transactionHash']}:{receipt['operationIndex']}"
            other = seen_operations.setdefault(key, receipt.get("paymentId"))
            if other != receipt.get("paymentId"):
                errors.append(f"entry {i}: one ledger operation cannot prove two payments")
        if receipt.get("idempotencyKey"):
            key = f"{receipt.get('sender')}\n{receipt['idempotencyKey']}"
            other = seen_idempotency.setdefault(key, receipt.get("paymentId"))
            if other != receipt.get("paymentId"):
                errors.append(f"entry {i}: idempotency conflict")
        issued = receipt.get("issuedAtMs")
        if isinstance(issued, (int, float)):
            if last_issued is not None and issued < last_issued:
                errors.append(f"entry {i}: issuedAtMs goes backwards (reordered)")
            last_issued = issued
            fresh = receipt.get("evidenceFreshnessMs")
            if isinstance(fresh, (int, float)) and now_ms > issued + fresh:
                expired = True
    head = prev
    if doc.get("headDigest") and doc["headDigest"] != head:
        errors.append("headDigest mismatch (truncated/extended/tampered)")
    if expected_head and expected_head != head:
        errors.append("head hash != externally anchored expected head")
    if not expected_head:
        warnings.append("head not externally anchored: pass --expected-head from a "
                        "separate channel to catch a fully rewritten bundle")
    status = "INVALID" if errors else "EXPIRED" if expired else "VERIFIED"
    return {"status": status, "count": len(entries), "headHash": head,
            "declaredHeadHash": doc.get("headDigest"), "network": network,
            "errors": errors, "warnings": warnings}


def verify_chain_export(doc, expected_head=None, expected_count=None):
    inner = doc.get("chain") if isinstance(doc.get("chain"), dict) else doc
    chain = inner.get("chain") if isinstance(inner, dict) else None
    if not isinstance(chain, list):
        return {"status": "UNVERIFIED", "errors": ["no chain array found"],
                "warnings": [], "count": 0, "headHash": None}
    errors = []
    genesis = "0" * 64
    seen = set()
    for i, entry in enumerate(chain):
        if entry.get("index") != i:
            errors.append(f"entry {i}: index {entry.get('index')} (missing/reordered)")
        want_prev = genesis if i == 0 else chain[i - 1].get("hash")
        if entry.get("prevHash") != want_prev:
            errors.append(f"entry {i}: prevHash mismatch (fork/reorder/truncate)")
        rest = {k: v for k, v in entry.items() if k != "hash"}
        want_hash = hashlib.sha256(
            ("stellar-aegis/chain/v1\n" + canonical_json(rest)).encode("utf-8")
        ).hexdigest()
        if entry.get("hash") != want_hash:
            errors.append(f"entry {i}: hash mismatch (tampered)")
        if entry.get("hash") in seen:
            errors.append(f"entry {i}: replayed hash")
        seen.add(entry.get("hash"))
    head = chain[-1]["hash"] if chain else genesis
    declared = inner.get("head") or doc.get("head")
    if declared and declared != head:
        errors.append("head mismatch (truncated/extended/tampered)")
    if expected_head and expected_head != head:
        errors.append("head hash != externally anchored expected head")
    if expected_count is not None and len(chain) != expected_count:
        errors.append(f"length {len(chain)} != expected {expected_count}")
    return {"status": "INVALID" if errors else "VERIFIED",
            "count": len(chain), "headHash": head,
            "errors": errors, "warnings": []}


def verify(doc, now_ms, expected_head=None, expected_count=None):
    if not isinstance(doc, dict):
        return {"status": "UNVERIFIED", "errors": ["evidence is not an object"],
                "warnings": [], "count": 0, "headHash": None}
    if doc.get("format") == "stellar-aegis/evidence-bundle/v1":
        return verify_bundle(doc, now_ms, expected_head, expected_count)
    if doc.get("chain") or doc.get("format") == "stellar-aegis/chain/v1":
        return verify_chain_export(doc, expected_head, expected_count)
    return {"status": "UNVERIFIED",
            "errors": ["unrecognized evidence format (expected evidence bundle or chain export)"],
            "warnings": [], "count": 0, "headHash": None}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("file", help="evidence bundle / chain export JSON")
    parser.add_argument("--expected-head", help="externally anchored head digest")
    parser.add_argument("--expected-count", type=int,
                        help="externally anchored receipt/entry count")
    parser.add_argument("--now-ms", type=int, default=None,
                        help="evaluation time in epoch ms (default: now); "
                             "use the bundle export time to check a sample "
                             "inside its freshness window")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args(argv)
    try:
        with open(args.file, encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"error: cannot read evidence JSON: {exc}", file=sys.stderr)
        return 2
    now_ms = args.now_ms if args.now_ms is not None else int(time.time() * 1000)
    result = verify(doc, now_ms, args.expected_head, args.expected_count)
    result["disclaimer"] = DISCLAIMER
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(f"status: {result['status']}")
        print(f"count: {result['count']}  head: {result['headHash']}")
        for err in result["errors"]:
            print(f"error: {err}")
        for warn in result["warnings"]:
            print(f"warning: {warn}")
        print(DISCLAIMER)
    return {"VERIFIED": 0, "EXPIRED": 3}.get(result["status"], 1)


if __name__ == "__main__":
    sys.exit(main())
