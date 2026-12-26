"""Independent re-implementation of Praesidium evidence formats.

Standard library only. This module deliberately shares no code with
the main implementation: canonical serializations, digests, chain
linkage, replay rules and certificate checks are re-derived here from
the published format descriptions so a bug (or a lie) in the main
code cannot rubber-stamp itself.

Formats checked:
  * payment receipt v1 (length-prefixed canonical bytes, SHA-256)
  * evidence bundle v1 (hash-chained receipts, genesis/head digests)
  * signed proof certificate v2 (canonical JSON + Ed25519, pinned issuer)
  * dual-source ledger corroboration rule (disagreement => UNKNOWN)

Honest limit: VERIFIED here means the exported evidence is internally
consistent, complete against its declared/anchored head, correctly
bound and fresh. A receipt is NOT proof of payment; the ledger
transaction is. A fully rewritten bundle is only caught against an
externally anchored head/count.
"""
import hashlib
import json
import re

from . import ed25519

HEX64 = re.compile(r"^[0-9a-f]{64}$")
RECEIPT_STATUSES = {"PROPOSED", "EXECUTED", "VERIFIED", "FAILED", "UNKNOWN"}
PREFLIGHT_VERDICTS = {"GO", "RISKY", "WILL FAIL"}
GATE_LABELS = {"READY FOR HUMAN SIGNING", "DRAFT — DO NOT SIGN"}
NETWORK_PASSPHRASES = {
    "public": "Public Global Stellar Network ; September 2015",
    "testnet": "Test SDF Network ; September 2015",
}
DISCLAIMER = (
    "Internal receipt/chain/certificate integrity only — NOT proof of "
    "payment. Verify each ledger hash independently on Horizon/explorer. "
    "A fully rewritten bundle is only caught against an externally "
    "anchored head/count."
)


def canonical_json(value) -> str:
    """Sorted-key, separator-free JSON (JS JSON.stringify semantics
    for the JSON value shapes used in these formats)."""
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    if isinstance(value, (int, float)):
        if isinstance(value, float) and value.is_integer() and abs(value) < 1e21:
            return str(int(value))
        return json.dumps(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(
            json.dumps(k, ensure_ascii=False) + ":" + canonical_json(value[k])
            for k in sorted(value)
        ) + "}"
    raise TypeError(f"not a JSON value: {type(value)}")


def _field(parts, value):
    raw = str(value if value is not None else "").encode("utf-8")
    parts.append(len(raw).to_bytes(8, "big"))
    parts.append(raw)


def _digest_parts(parts) -> str:
    chunks = []
    for part in parts:
        _field(chunks, part)
    return hashlib.sha256(b"".join(chunks)).hexdigest()


def receipt_digest(receipt) -> str:
    parts = []
    _field(parts, "stellar-aegis/payment-receipt/v1")
    for value in (
        receipt.get("paymentId"), receipt.get("sender"),
        receipt.get("destination"), receipt.get("asset"),
        receipt.get("amount"), receipt.get("memo") or "",
        receipt.get("idempotencyKey") or "",
        receipt.get("preflightVerdict"), receipt.get("finalGateResult"),
        receipt.get("status"), receipt.get("transactionHash") or "",
        "" if receipt.get("operationIndex") is None
        else str(receipt["operationIndex"]),
        "" if receipt.get("ledger") is None else str(receipt["ledger"]),
        receipt.get("ledgerVerificationResult"),
    ):
        _field(parts, value)
    actions = receipt.get("recoveryActions") or []
    _field(parts, str(len(actions)))
    for action in actions:
        _field(parts, action)
    for value in (
        receipt.get("reconciliationResult"),
        str(receipt.get("issuedAtMs")),
        str(receipt.get("evidenceFetchedAtMs")),
        str(receipt.get("evidenceFreshnessMs")),
    ):
        _field(parts, value)
    return hashlib.sha256(b"".join(parts)).hexdigest()


def _stroops(value):
    m = re.fullmatch(r"(\d+)(?:\.(\d{1,7}))?", str(value if value is not None else ""))
    if not m:
        return None
    return int(m.group(1)) * 10_000_000 + int((m.group(2) or "").ljust(7, "0") or "0")


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def verify_receipt(r):
    """Return (ok, detail). Fail-closed on type confusion."""
    if not isinstance(r, dict):
        return False, "receipt must be an object"
    for key in ("paymentId", "sender", "destination", "asset"):
        if not isinstance(r.get(key), str) or not r[key]:
            return False, "receipt identity fields must be non-empty strings"
    for key in ("amount", "ledgerVerificationResult", "reconciliationResult"):
        if not isinstance(r.get(key), str):
            return False, f"receipt {key} must be a string"
    for key in ("memo", "idempotencyKey", "transactionHash"):
        if r.get(key) is not None and not isinstance(r.get(key), str):
            return False, f"receipt {key} must be a string when present"
    actions = r.get("recoveryActions")
    if actions is not None and (
        not isinstance(actions, list)
        or any(not isinstance(a, str) for a in actions)
    ):
        return False, "recoveryActions must be an array of strings"
    for key in ("issuedAtMs", "evidenceFetchedAtMs", "evidenceFreshnessMs"):
        if not _is_int(r.get(key)) or r[key] < 0:
            return False, f"receipt {key} must be a non-negative integer"
    if r.get("status") not in RECEIPT_STATUSES:
        return False, "unknown receipt status"
    amount = _stroops(r["amount"])
    if amount is None or amount <= 0:
        return False, "receipt amount must be a positive Stellar amount"
    if r.get("idempotencyKey") == "" or r.get("transactionHash") == "":
        return False, "optional identity fields must be absent or non-empty"
    if r.get("preflightVerdict") not in PREFLIGHT_VERDICTS:
        return False, "preflight verdict is not a known verdict"
    if r.get("finalGateResult") not in GATE_LABELS:
        return False, "final gate result is not a known gate label"
    op = r.get("operationIndex")
    if op is not None and (not _is_int(op) or op < 0 or op >= 100):
        return False, "operation index out of range (max 100 operations)"
    ledger = r.get("ledger")
    if ledger is not None and (not _is_int(ledger) or ledger <= 0):
        return False, "ledger must be positive when present"
    if r["evidenceFetchedAtMs"] > r["issuedAtMs"] or (
        r["issuedAtMs"] - r["evidenceFetchedAtMs"] > r["evidenceFreshnessMs"]
    ):
        return False, "receipt evidence is stale or timestamps inconsistent"
    status = r["status"]
    proven = r["ledgerVerificationResult"] == "proven"
    if status == "VERIFIED":
        if (
            not r.get("transactionHash") or not _is_int(op) or op < 0
            or not (ledger and ledger > 0) or not proven
            or r["finalGateResult"] != "READY FOR HUMAN SIGNING"
            or r["preflightVerdict"] == "WILL FAIL"
        ):
            return False, ("VERIFIED receipt requires hash, operation index, "
                           "ledger, proven verification and a passed gate")
    elif status == "EXECUTED":
        if not r.get("transactionHash") or not _is_int(op):
            return False, "EXECUTED receipt requires hash and operation index"
        if proven:
            return False, "EXECUTED with proven evidence must be VERIFIED"
    elif status == "PROPOSED":
        if proven or r.get("transactionHash") is not None or ledger is not None:
            return False, "proposed action must not claim settlement"
    elif proven:
        return False, "unknown/failed action must not claim proven settlement"
    digest = r.get("integrityDigest")
    if not isinstance(digest, str) or not HEX64.match(digest):
        return False, "integrity digest missing or malformed"
    if digest != receipt_digest(r):
        return False, "integrity digest mismatch (tampered or unsealed)"
    return True, digest


def genesis_digest(network_passphrase) -> str:
    return _digest_parts(
        ["stellar-aegis/evidence-chain/v1/genesis", network_passphrase])


def chain_digest(network_passphrase, seq, prev, receipt_digest_hex) -> str:
    return _digest_parts(
        ["stellar-aegis/evidence-chain/v1/entry", network_passphrase,
         str(seq), prev, receipt_digest_hex])


def verify_bundle(doc, now_ms, expected_head=None, expected_count=None,
                  expected_network=None):
    """Classify an evidence bundle. Returns a result dict with status
    VERIFIED / INVALID / INCOMPLETE / EXPIRED."""
    errors, warnings = [], []

    def result(status, **kw):
        base = {"status": status, "ok": status == "VERIFIED",
                "disclaimer": DISCLAIMER, "errors": errors,
                "warnings": warnings, "headHash": None, "count": None,
                "network": None, "ledgerEvidence": []}
        base.update(kw)
        return base

    if not isinstance(doc, dict) or doc.get("format") != "stellar-aegis/evidence-bundle/v1":
        errors.append("not a stellar-aegis/evidence-bundle/v1 document")
        return result("INVALID")
    network = doc.get("network")
    entries = doc.get("receipts")
    if not network or not isinstance(entries, list):
        errors.append("bundle missing network/receipts")
        return result("INCOMPLETE")
    name = next((k for k, v in NETWORK_PASSPHRASES.items() if v == network),
                "custom")
    if expected_network:
        want = NETWORK_PASSPHRASES.get(expected_network, expected_network)
        if network != want:
            errors.append(f"network mismatch: bound to {name}, "
                          f"expected {expected_network}")
    if not entries:
        errors.append("evidence contains no receipts (missing evidence)")
        return result("INCOMPLETE", network=name, count=0,
                      headHash=doc.get("headDigest"))
    if doc.get("receiptCount") != len(entries):
        errors.append(f"receiptCount {doc.get('receiptCount')} != actual "
                      f"{len(entries)} (missing/extra entries)")
    exported = doc.get("exportedAtMs")
    if not _is_int(exported) or exported < 0:
        errors.append("exportedAtMs must be a non-negative integer")
    elif exported > now_ms + 60_000:
        errors.append("exportedAtMs is in the future")
    if not isinstance(doc.get("headDigest"), str) or not HEX64.match(doc["headDigest"]):
        errors.append("headDigest is not a 64-char lowercase hex digest")
    if expected_count is not None and len(entries) < expected_count:
        errors.append(f"only {len(entries)} of expected {expected_count} "
                      "receipts present (truncated)")
        return result("INCOMPLETE", network=name, count=len(entries),
                      headHash=doc.get("headDigest"))
    if expected_count is not None and len(entries) > expected_count:
        errors.append("receipt count exceeds externally anchored count")

    prev = genesis_digest(network)
    seen_digests, by_payment, by_operation, by_idempotency = set(), {}, {}, {}
    expired = False
    last_issued = None
    ledger_evidence = []
    for i, entry in enumerate(entries):
        if not isinstance(entry, dict):
            errors.append(f"entry {i}: not an object")
            continue
        if entry.get("seq") != i:
            errors.append(f"entry {i}: seq {entry.get('seq')} (missing/reordered)")
        if entry.get("prevDigest") != prev:
            errors.append(f"entry {i}: prevDigest mismatch "
                          "(missing/duplicate/reordered/forked)")
        receipt = entry.get("receipt") if isinstance(entry.get("receipt"), dict) else {}
        want = chain_digest(network, i, prev, receipt.get("integrityDigest") or "")
        if entry.get("chainDigest") != want:
            errors.append(f"entry {i}: chainDigest mismatch (tampered)")
        prev = entry.get("chainDigest")
        ok, detail = verify_receipt(receipt)
        if not ok:
            errors.append(f"entry {i}: receipt invalid: {detail}")
        else:
            digest = receipt["integrityDigest"]
            if digest in seen_digests:
                errors.append(f"entry {i}: replay of an already-registered receipt")
            owner = by_payment.get(receipt["paymentId"])
            if owner and owner != digest:
                errors.append(f"entry {i}: payment id bound to a different receipt")
            tx, op = receipt.get("transactionHash"), receipt.get("operationIndex")
            if tx and _is_int(op):
                key = f"{tx}:{op}"
                if by_operation.get(key) not in (None, receipt["paymentId"]):
                    errors.append(f"entry {i}: one ledger operation cannot "
                                  "prove two payments (duplicate settlement)")
                by_operation[key] = receipt["paymentId"]
            if receipt.get("idempotencyKey"):
                key = receipt["sender"] + "\n" + receipt["idempotencyKey"]
                if by_idempotency.get(key) not in (None, receipt["paymentId"]):
                    errors.append(f"entry {i}: sender+idempotency key cannot "
                                  "prove two payments")
                by_idempotency[key] = receipt["paymentId"]
            seen_digests.add(digest)
            by_payment[receipt["paymentId"]] = digest
            if tx:
                ledger_evidence.append({
                    "hash": tx, "ledger": receipt.get("ledger"),
                    "operationIndex": op, "network": name,
                    "horizon": (f"https://horizon-testnet.stellar.org/transactions/{tx}"
                                if name == "testnet" else
                                f"https://horizon.stellar.org/transactions/{tx}"
                                if name == "public" else None),
                })
        issued = receipt.get("issuedAtMs")
        if _is_int(issued):
            if last_issued is not None and issued < last_issued:
                errors.append(f"entry {i}: issuedAtMs goes backwards (reordered)")
            last_issued = issued
            if _is_int(exported) and issued > exported:
                errors.append(f"entry {i}: issued after bundle export time")
            if issued > now_ms + 60_000:
                errors.append(f"entry {i}: issuedAtMs is in the future")
            fresh = receipt.get("evidenceFreshnessMs")
            if _is_int(fresh) and now_ms > issued + fresh:
                expired = True
    head = prev
    if doc.get("headDigest") != head:
        errors.append("headDigest mismatch (truncated/extended/tampered)")
    if expected_head and expected_head != head:
        errors.append("head hash != externally anchored expected head "
                      "(forked or rewritten history)")
    if not expected_head:
        warnings.append("head not externally anchored: pass --expected-head "
                        "from a separate channel to catch a rewritten bundle")
    status = "INVALID" if errors else "EXPIRED" if expired else "VERIFIED"
    return result(status, network=name, count=len(entries), headHash=head,
                  ledgerEvidence=ledger_evidence)


def _trusted_entry(trusted_issuers, issuer_id):
    """Normalize a pinned issuer entry.

    Accepted forms (pinned OUT-OF-BAND by the reader, never taken from
    the evidence itself):
      "issuerId": "<publicKeyHex>"                      (no window)
      "issuerId": {"publicKeyHex": ..., "notBeforeMs": ...,
                   "notAfterMs": ...,        # rotation boundary
                   "revokedAtMs": ...,       # revocation time
                   "compromisedSinceMs": ...}  # compromise window start
    Returns (publicKeyHex|None, entry_dict). A signature proves
    integrity relative to this key; it never proves the signed
    claims are true -- rerun the tests to check claims.
    """
    raw = (trusted_issuers or {}).get(issuer_id)
    if isinstance(raw, str):
        return raw.lower(), {}
    if isinstance(raw, dict):
        pub = raw.get("publicKeyHex")
        return (pub.lower() if isinstance(pub, str) else None), raw
    return None, {}


def _issuer_window_errors(entry, issued_ms):
    """Rotation/revocation windows judged at issuance time.

    Pre-rotation documents keep verifying; old-key use after the
    rotation boundary (notAfterMs) is rejected. Revocation rejects
    issuance at/after compromisedSinceMs when known, else at/after
    revokedAtMs. Missing/invalid issuance time fails closed when a
    window is declared.
    """
    errors = []
    bounded = any(entry.get(k) is not None for k in
                  ("notBeforeMs", "notAfterMs", "revokedAtMs",
                   "compromisedSinceMs"))
    if bounded and not _is_int(issued_ms):
        return ["ISSUER_WINDOW_UNCHECKABLE_NO_ISSUANCE_TIME"]
    if _is_int(entry.get("notBeforeMs")) and issued_ms < entry["notBeforeMs"]:
        errors.append("ISSUER_KEY_NOT_YET_VALID_AT_ISSUANCE")
    if _is_int(entry.get("notAfterMs")) and issued_ms >= entry["notAfterMs"]:
        errors.append("ISSUER_KEY_ROTATED_AWAY_BEFORE_ISSUANCE")
    comp = entry.get("compromisedSinceMs")
    if _is_int(comp) and issued_ms >= comp:
        errors.append("ISSUER_KEY_REVOKED_COMPROMISE_WINDOW")
    elif _is_int(entry.get("revokedAtMs")) and issued_ms >= entry["revokedAtMs"]:
        errors.append("ISSUER_KEY_REVOKED_BEFORE_ISSUANCE")
    return errors


def verify_certificate(cert, trusted_issuers, now_ms):
    """Verify a signed proof certificate against PINNED issuer keys.
    A self-embedded key proves nothing: without pinned trust the
    result is INVALID (fail-closed)."""
    if not isinstance(cert, dict):
        return {"result": "INVALID", "reasons": ["MALFORMED_CERTIFICATE"]}
    signature = cert.get("signature")
    if not signature:
        return {"result": "INVALID",
                "reasons": ["UNSIGNED_CERTIFICATE_DIGEST_IS_NOT_A_SIGNATURE"]}
    digest = cert.get("digest")
    if not digest:
        return {"result": "INVALID", "reasons": ["MISSING_DIGEST"]}
    body = {k: v for k, v in cert.items() if k not in ("signature", "digest")}
    recomputed = hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest()
    if recomputed != digest:
        return {"result": "INVALID", "reasons": ["TAMPERED_DIGEST_MISMATCH"]}
    trusted, entry = _trusted_entry(trusted_issuers, cert.get("issuerId"))
    if not trusted or not HEX64.match(trusted):
        return {"result": "INVALID", "reasons": ["TRUSTED_ISSUER_NOT_CONFIGURED"]}
    issued = cert.get("issuedAtMs")
    window = _issuer_window_errors(entry, issued if _is_int(issued) else now_ms)
    if window:
        return {"result": "INVALID", "reasons": window}
    if not isinstance(signature, dict) or signature.get("algorithm") != "Ed25519":
        return {"result": "INVALID", "reasons": ["UNSUPPORTED_SIGNATURE_ALGORITHM"]}
    if signature.get("publicKeyHex") != trusted:
        return {"result": "INVALID", "reasons": ["SIGNER_KEY_NOT_TRUSTED"]}
    sig_hex = signature.get("signatureHex") or ""
    if not re.fullmatch(r"[0-9a-f]{128}", sig_hex):
        return {"result": "INVALID", "reasons": ["MALFORMED_SIGNATURE"]}
    payload = {**body, "digest": digest}
    message = ("stellar-praesidium/proof-certificate/v1\n"
               + canonical_json(payload)).encode("utf-8")
    if not ed25519.verify(bytes.fromhex(trusted), message, bytes.fromhex(sig_hex)):
        return {"result": "INVALID", "reasons": ["SIGNATURE_INVALID"]}
    expires = cert.get("expiresAtMs")
    if expires is not None and now_ms > expires:
        return {"result": "INVALID", "reasons": ["CERTIFICATE_EXPIRED"]}
    return {"result": "VERIFIED",
            "reasons": ["ED25519_SIGNATURE_VERIFIED", "DIGEST_MATCHES"],
            "issuerId": cert.get("issuerId")}


def corroborate_ledger_sources(observations):
    """Dual-source rule, re-derived: >=2 independent origins must agree
    exactly on (found, successful, ledger). Disagreement or a single
    source is UNKNOWN/UNVERIFIED -- never settled, never failed."""
    usable = [o for o in observations if isinstance(o, dict) and o.get("origin")]
    origins = {o["origin"] for o in usable}
    if len(origins) < 2:
        return {"verdict": "UNKNOWN", "reason": "SINGLE_SOURCE_NOT_CORROBORATED"}
    views = {(bool(o.get("found")), bool(o.get("successful")), o.get("ledger"))
             for o in usable}
    if len(views) != 1:
        return {"verdict": "UNKNOWN", "reason": "SOURCE_DISAGREEMENT_FAIL_CLOSED"}
    found, successful, ledger = next(iter(views))
    if not found:
        return {"verdict": "UNKNOWN", "reason": "NOT_FOUND_ON_ANY_SOURCE"}
    return {"verdict": "SETTLED" if successful else "FAILED_ON_LEDGER",
            "reason": "SOURCES_AGREE", "ledger": ledger}


# --- RIVF additions: sequence/fencing, settlement proof, report integrity ---

def verify_fencing_log(entries, acked_ids=None):
    """Verify a leader/fencing log independently.

    Each entry: {seq:int, epoch:int, leader:str, writeId:str,
    acked:bool}. Invariants: seq contiguous from 0; epoch never
    decreases; a write from an older epoch after a newer epoch was
    seen is a stale-leader violation; writeIds unique (no duplicate
    settlement/write); every acked writeId in acked_ids must still be
    present (recovery after acknowledged write must not lose it).
    Returns dict status VERIFIED/INVALID/INCOMPLETE."""
    errors = []
    if not isinstance(entries, list) or not entries:
        return {"status": "INCOMPLETE", "ok": False,
                "errors": ["fencing log empty or not a list"],
                "disclaimer": DISCLAIMER}
    seen_writes, max_epoch, acked_present = set(), -1, set()
    epoch_leader = {}
    for i, e in enumerate(entries):
        if not isinstance(e, dict):
            errors.append(f"entry {i}: not an object"); continue
        if e.get("seq") != i:
            errors.append(f"entry {i}: seq {e.get('seq')} (gap/reorder/partition loss)")
        epoch = e.get("epoch")
        if not _is_int(epoch) or epoch < 0:
            errors.append(f"entry {i}: epoch must be a non-negative integer"); continue
        if epoch < max_epoch:
            errors.append(f"entry {i}: stale leader epoch {epoch} after {max_epoch} (fencing violated)")
        max_epoch = max(max_epoch, epoch)
        wid = e.get("writeId")
        if not isinstance(wid, str) or not wid:
            errors.append(f"entry {i}: writeId missing")
        elif wid in seen_writes:
            errors.append(f"entry {i}: duplicate writeId {wid}")
        else:
            seen_writes.add(wid)
            if e.get("acked") is True:
                acked_present.add(wid)
        leader = e.get("leader")
        if not isinstance(leader, str) or not leader:
            errors.append(f"entry {i}: leader missing")
        elif epoch in epoch_leader and epoch_leader[epoch] != leader:
            # One epoch, one leader -- strictly. A second leader in the
            # same epoch is split-brain even if epochs never decrease.
            errors.append(
                f"entry {i}: epoch {epoch} leader changed "
                f"{epoch_leader[epoch]!r} -> {leader!r} "
                "(one epoch must have exactly one leader)")
        else:
            epoch_leader[epoch] = leader
    missing_acked = sorted(set(acked_ids or []) - acked_present)
    if missing_acked:
        errors.append(f"acknowledged writes lost after recovery: {missing_acked}")
    status = "INVALID" if errors else "VERIFIED"
    return {"status": status, "ok": status == "VERIFIED", "errors": errors,
            "maxEpoch": max_epoch, "writes": len(seen_writes),
            "ackedPresent": sorted(acked_present), "disclaimer": DISCLAIMER}


def verify_settlement_proof(receipt, observations, now_ms=None):
    """Settlement proof = valid VERIFIED receipt AND >=2 independent
    ledger sources agreeing the tx succeeded at the receipt's ledger,
    where EVERY observation is bound to the receipt's exact
    transactionHash AND operationIndex. Sources agreeing with each
    other about a different transaction prove nothing about this
    receipt. Missing/mismatched binding is UNKNOWN (fail-closed),
    never SETTLED."""
    ok, detail = verify_receipt(receipt)
    if not ok:
        return {"verdict": "UNKNOWN", "reason": f"RECEIPT_INVALID:{detail}",
                "disclaimer": DISCLAIMER}
    if receipt.get("status") != "VERIFIED":
        return {"verdict": "UNKNOWN", "reason": "RECEIPT_NOT_VERIFIED_STATUS",
                "disclaimer": DISCLAIMER}
    want_hash = receipt.get("transactionHash")
    want_op = receipt.get("operationIndex")
    if not isinstance(want_hash, str) or not HEX64.match(want_hash.lower()) \
            or not _is_int(want_op) or want_op < 0:
        return {"verdict": "UNKNOWN",
                "reason": "RECEIPT_MISSING_TX_BINDING",
                "disclaimer": DISCLAIMER}
    usable = [o for o in (observations or [])
              if isinstance(o, dict) and o.get("origin")]
    for o in usable:
        got_hash = o.get("transactionHash")
        if not isinstance(got_hash, str) or not got_hash:
            return {"verdict": "UNKNOWN",
                    "reason": "OBSERVATION_NOT_BOUND_MISSING_TRANSACTION_HASH",
                    "origin": o.get("origin"), "disclaimer": DISCLAIMER}
        if got_hash.lower() != want_hash.lower():
            return {"verdict": "UNKNOWN",
                    "reason": "TRANSACTION_HASH_MISMATCH_RECEIPT_VS_SOURCE",
                    "origin": o.get("origin"), "disclaimer": DISCLAIMER}
        got_op = o.get("operationIndex")
        if not _is_int(got_op):
            return {"verdict": "UNKNOWN",
                    "reason": "OBSERVATION_NOT_BOUND_MISSING_OPERATION_INDEX",
                    "origin": o.get("origin"), "disclaimer": DISCLAIMER}
        if got_op != want_op:
            return {"verdict": "UNKNOWN",
                    "reason": "OPERATION_INDEX_MISMATCH_RECEIPT_VS_SOURCE",
                    "origin": o.get("origin"), "disclaimer": DISCLAIMER}
    corr = corroborate_ledger_sources(usable)
    if corr["verdict"] != "SETTLED":
        return {"verdict": "UNKNOWN", "reason": corr["reason"],
                "disclaimer": DISCLAIMER}
    if corr.get("ledger") != receipt.get("ledger"):
        return {"verdict": "UNKNOWN", "reason": "LEDGER_MISMATCH_RECEIPT_VS_SOURCES",
                "disclaimer": DISCLAIMER}
    return {"verdict": "SETTLED", "reason": "RECEIPT_AND_DUAL_SOURCE_AGREE",
            "ledger": corr["ledger"], "disclaimer": DISCLAIMER}


REPORT_DOMAIN = "stellar-praesidium/rivf-report/v1\n"


def report_digest(report) -> str:
    body = {k: v for k, v in report.items()
            if k not in ("reportDigest", "signature")}
    return hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest()


def report_signing_message(report) -> bytes:
    """Exact bytes the report issuer signs: domain + canonical body
    including reportDigest. Re-sealing altered content therefore
    needs the issuer's private key, not just a recomputed digest."""
    body = {k: v for k, v in report.items() if k != "signature"}
    return (REPORT_DOMAIN + canonical_json(body)).encode("utf-8")


def seal_report(report, issuer_id=None, public_key_hex=None, sign_fn=None):
    """Seal = digest + Ed25519 signature by a pinned issuer.

    sign_fn(message_bytes) -> signature bytes is supplied by the
    issuer's own tooling (see tools/report_signer.py); this verifier
    module holds no private keys. Unsigned sealing is refused."""
    if not issuer_id or not public_key_hex or sign_fn is None:
        raise ValueError(
            "seal_report requires issuer_id, public_key_hex and sign_fn; "
            "a bare digest is not a seal")
    if not HEX64.match(str(public_key_hex).lower()):
        raise ValueError("public_key_hex must be 64 hex chars")
    sealed = dict(report)
    sealed.pop("signature", None)
    sealed["reportDigest"] = report_digest(sealed)
    signature = sign_fn(report_signing_message(sealed))
    if not isinstance(signature, (bytes, bytearray)) or len(signature) != 64:
        raise ValueError("sign_fn must return a 64-byte Ed25519 signature")
    sealed["signature"] = {
        "algorithm": "Ed25519", "issuerId": issuer_id,
        "publicKeyHex": str(public_key_hex).lower(),
        "signatureHex": bytes(signature).hex()}
    return sealed


def _results_all_pass(node, path="results"):
    """Every recorded result must be PASS: any ok/pass False or any
    non-zero exitCode anywhere under results fails the report. An
    empty results object proves nothing and fails too."""
    errors = []
    if isinstance(node, dict):
        if not node:
            errors.append(f"{path}: empty (no results recorded)")
        for key, value in node.items():
            if key in ("ok", "pass") and value is not True:
                errors.append(f"{path}.{key} is not PASS ({value!r})")
            elif key == "exitCode" and value != 0:
                errors.append(f"{path}.exitCode is not 0 ({value!r})")
            else:
                errors.extend(_results_all_pass(value, f"{path}.{key}"))
    elif isinstance(node, list):
        if not node and path.rsplit(".", 1)[-1] in (
                "results", "adversarial", "checks", "tests"):
            errors.append(f"{path}: empty list (no results recorded)")
        for i, value in enumerate(node):
            errors.extend(_results_all_pass(value, f"{path}[{i}]"))
    return errors


def verify_report(report, now_ms, max_age_ms=None, trusted_issuers=None):
    """Independently verify a RIVF JSON report: Ed25519 signature by
    an issuer pinned OUT-OF-BAND in trusted_issuers {issuerId:
    publicKeyHex}, digest intact, provenance present, EVERY recorded
    result PASS, not expired. A report altered and re-sealed with a
    different key is rejected because its key is not the pinned one;
    an unsigned report is rejected outright. The signature proves
    who sealed it and that it was not altered -- NOT that its claims
    are true; rerun reproduce.sh to check the claims."""
    if not isinstance(report, dict):
        return {"status": "INVALID", "ok": False, "errors": ["not an object"]}
    errors = []
    for key in ("commit", "ranAtUtc", "environment", "results", "validation"):
        if key not in report:
            errors.append(f"missing provenance field: {key}")
    if report.get("reportDigest") != report_digest(report):
        errors.append("reportDigest mismatch (altered after sealing)")
    signature = report.get("signature")
    if not isinstance(signature, dict):
        errors.append("missing Ed25519 signature (unsigned report rejected)")
    else:
        issuer = signature.get("issuerId")
        trusted, entry = _trusted_entry(trusted_issuers, issuer)
        if signature.get("algorithm") != "Ed25519":
            errors.append("unsupported signature algorithm")
        elif not trusted or not HEX64.match(trusted):
            errors.append(
                f"issuer {issuer!r} not pinned in trusted_issuers "
                "(pin the issuer public key out-of-band)")
        elif _issuer_window_errors(entry, report.get("generatedAtMs")):
            errors.extend(_issuer_window_errors(
                entry, report.get("generatedAtMs")))
        elif signature.get("publicKeyHex") != trusted:
            errors.append("signer key is not the pinned issuer key "
                          "(re-sealed by a different key)")
        elif not re.fullmatch(r"[0-9a-f]{128}",
                              signature.get("signatureHex") or ""):
            errors.append("malformed signatureHex")
        elif not ed25519.verify(
                bytes.fromhex(trusted),
                report_signing_message(report),
                bytes.fromhex(signature["signatureHex"])):
            errors.append("Ed25519 signature invalid")
    if "results" in report:
        errors.extend(_results_all_pass(report["results"]))
    generated = report.get("generatedAtMs")
    if not _is_int(generated):
        errors.append("generatedAtMs missing (cannot check freshness)")
    elif generated > now_ms + 60_000:
        errors.append("generatedAtMs in the future")
    elif max_age_ms is not None and now_ms - generated > max_age_ms:
        return {"status": "EXPIRED", "ok": False,
                "errors": errors + ["report older than max_age_ms"]}
    status = "INVALID" if errors else "VERIFIED"
    return {"status": status, "ok": status == "VERIFIED", "errors": errors,
            "disclaimer": DISCLAIMER}


def verify_recovery_evidence(doc, now_ms):
    """Verify a recovery/failover evidence bundle as one unit.

    doc: {"fencing": {"entries": [...], "ackedIds": [...]},
          "bundle": <evidence bundle>, "expectedHead": ...,
          "expectedCount": ..., "expectedNetwork": ...}
    Proves, from the exported evidence alone: acknowledged writes
    are still present after recovery, duplicate settlement count is
    0 (one ledger operation / idempotency key proves one payment),
    no stale leader wrote after a newer epoch, leader changes only
    with an epoch bump (fencing), and the receipt bundle verifies
    against its anchored head. This is evidence verification, not a
    production HA claim: the two-VM chaos run behind such a bundle
    does not guarantee chassis/AZ anti-affinity or production
    failover behaviour.
    """
    if not isinstance(doc, dict):
        return {"status": "INVALID", "ok": False,
                "errors": ["recovery evidence must be an object"],
                "disclaimer": DISCLAIMER}
    fencing = doc.get("fencing") or {}
    f = verify_fencing_log(fencing.get("entries"),
                           acked_ids=fencing.get("ackedIds"))
    bundle = doc.get("bundle") or {}
    b = verify_bundle(bundle, now_ms,
                      expected_head=doc.get("expectedHead"),
                      expected_count=doc.get("expectedCount"),
                      expected_network=doc.get("expectedNetwork"))
    seen_ops, seen_idem, duplicates = {}, {}, 0
    acked_receipts = []
    for entry in bundle.get("receipts") or []:
        r = entry.get("receipt") or {} if isinstance(entry, dict) else {}
        acked_receipts.append(r.get("paymentId"))
        tx, op = r.get("transactionHash"), r.get("operationIndex")
        if tx and _is_int(op):
            key = f"{tx}:{op}"
            if key in seen_ops and seen_ops[key] != r.get("paymentId"):
                duplicates += 1
            seen_ops[key] = r.get("paymentId")
        if r.get("idempotencyKey"):
            key = str(r.get("sender")) + "\n" + str(r["idempotencyKey"])
            if key in seen_idem and seen_idem[key] != r.get("paymentId"):
                duplicates += 1
            seen_idem[key] = r.get("paymentId")
    errors = list(f["errors"]) + list(b["errors"])
    if duplicates:
        errors.append(f"duplicate settlement count {duplicates} != 0")
    # ackedIds in a recovery doc name acknowledged payments: the
    # recovered bundle must still carry every one of them.
    missing_payments = sorted(
        set(fencing.get("ackedIds") or []) - set(acked_receipts))
    if missing_payments:
        errors.append(
            f"acknowledged payments missing from recovered bundle: "
            f"{missing_payments}")
    status = "INVALID" if errors else (
        "VERIFIED" if f["ok"] and b["ok"] else b["status"])
    return {"status": status, "ok": status == "VERIFIED",
            "errors": errors, "duplicateSettlement": duplicates,
            "fencing": {"status": f["status"], "maxEpoch": f.get("maxEpoch"),
                        "ackedPresent": f.get("ackedPresent")},
            "bundle": {"status": b["status"], "count": b.get("count"),
                       "headHash": b.get("headHash")},
            "limit": "two-VM chaos evidence is not production HA; "
                     "chassis/AZ anti-affinity not guaranteed",
            "disclaimer": DISCLAIMER}


# --- Final gap closure (26 Dec 2026): signed receipts, Merkle, intent ---
def verify_signed_receipt(receipt, trusted_issuers=None, now_ms=None):
    """PASS/FAIL/INCONCLUSIVE. Digest alone is not authorship."""
    ok, detail = verify_receipt(receipt)
    if not ok:
        return {"result": "FAIL", "ok": False, "detail": detail, "disclaimer": DISCLAIMER}
    issuer = receipt.get("issuerId"); sig = receipt.get("signature")
    if not issuer or not isinstance(sig, dict):
        return {"result": "FAIL", "ok": False,
                "detail": "unsigned receipt: integrity only, not authorship",
                "disclaimer": DISCLAIMER}
    entry = (trusted_issuers or {}).get(issuer)
    if entry is None:
        return {"result": "INCONCLUSIVE", "ok": False,
                "detail": "issuer key not pinned out-of-band", "disclaimer": DISCLAIMER}
    pub = entry if isinstance(entry, str) else entry.get("publicKeyHex")
    if isinstance(entry, dict):
        if entry.get("revokedAtMs") is not None and now_ms is not None and now_ms >= entry["revokedAtMs"]:
            return {"result": "FAIL", "ok": False, "detail": "issuer key revoked", "disclaimer": DISCLAIMER}
        if entry.get("validFromMs") is not None and receipt.get("issuedAtMs", 0) < entry["validFromMs"]:
            return {"result": "FAIL", "ok": False, "detail": "issued before key validity", "disclaimer": DISCLAIMER}
        if entry.get("validUntilMs") is not None and receipt.get("issuedAtMs", 0) > entry["validUntilMs"]:
            return {"result": "FAIL", "ok": False, "detail": "issued after key validity", "disclaimer": DISCLAIMER}
    if sig.get("algorithm") != "Ed25519" or sig.get("publicKeyHex") != pub:
        return {"result": "FAIL", "ok": False, "detail": "signer key not trusted", "disclaimer": DISCLAIMER}
    payload = {"kind": "praesidium-signed-receipt", "issuerId": issuer,
               "integrityDigest": receipt.get("integrityDigest"),
               "paymentId": receipt.get("paymentId"),
               "status": receipt.get("status"),
               "issuedAtMs": receipt.get("issuedAtMs")}
    msg = ("stellar-praesidium/payment-receipt/v1\n" + canonical_json(payload)).encode()
    try:
        valid = ed25519.verify(bytes.fromhex(pub), msg,
                               bytes.fromhex(sig.get("signatureHex", "")))
    except Exception:
        valid = False
    return {"result": "PASS" if valid else "FAIL", "ok": valid,
            "detail": "issuer signature verified" if valid else "signature invalid",
            "disclaimer": DISCLAIMER}


def verify_merkle_proof(leaf_hash, steps, merkle_root, index=None):
    """Recompute root: node = sha256("stellar-aegis/proof-network/node/v1\\nL\\nR")."""
    if not HEX64.match(str(leaf_hash)) or not HEX64.match(str(merkle_root)):
        return {"result": "FAIL", "ok": False, "detail": "malformed hash"}
    h = leaf_hash
    for i, s in enumerate(steps or []):
        if not isinstance(s, dict) or not HEX64.match(str(s.get("hash", ""))) \
                or s.get("position") not in ("left", "right"):
            return {"result": "FAIL", "ok": False, "detail": f"step {i} malformed"}
        if index is not None:
            want = "right" if ((index >> i) & 1) == 0 else "left"
            if s["position"] != want:
                return {"result": "FAIL", "ok": False, "detail": f"step {i} position contradicts index"}
        left, right = (s["hash"], h) if s["position"] == "left" else (h, s["hash"])
        h = hashlib.sha256(
            f"stellar-aegis/proof-network/node/v1\n{left}\n{right}".encode()).hexdigest()
    ok = h == merkle_root
    return {"result": "PASS" if ok else "FAIL", "ok": ok,
            "detail": "merkle path recomputes root" if ok else "merkle root mismatch"}


def verify_intent_binding(receipt, intent):
    """Receipt fields must match the authorized intent exactly (stroops)."""
    errors = []
    for field in ("sender", "destination", "asset"):
        if intent.get(field) is not None and receipt.get(field) != intent.get(field):
            errors.append(f"{field} mismatch")
    if intent.get("amount") is not None:
        a, b = _stroops(receipt.get("amount")), _stroops(intent.get("amount"))
        if a is None or b is None or a != b:
            errors.append("amount mismatch (exact stroops)")
    if intent.get("memo") is not None and (receipt.get("memo") or "") != intent["memo"]:
        errors.append("memo mismatch")
    if intent.get("idempotencyKey") is not None \
            and receipt.get("idempotencyKey") != intent["idempotencyKey"]:
        errors.append("idempotencyKey mismatch")
    return {"result": "PASS" if not errors else "FAIL", "ok": not errors,
            "errors": errors, "disclaimer": DISCLAIMER}
