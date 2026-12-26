#!/usr/bin/env python3
"""Signed receipt authenticity, Merkle proof, intent binding."""
import hashlib, sys
from pathlib import Path
from _harness import NOW, Suite, clone, formats, make_receipt
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import report_signer
s = Suite("signed-receipt-merkle-intent")
seed = bytes(range(32)); pub = report_signer.public_key_hex(seed)
r = make_receipt()
v = formats.verify_signed_receipt(r, {"ops": pub}, NOW)
s.check("unsigned receipt FAIL (digest != authorship)", v["result"] == "FAIL", v["detail"])
payload = {"kind":"praesidium-signed-receipt","issuerId":"ops",
  "integrityDigest":r["integrityDigest"],"paymentId":r["paymentId"],
  "status":r["status"],"issuedAtMs":r["issuedAtMs"]}
msg = ("stellar-praesidium/payment-receipt/v1\n" + formats.canonical_json(payload)).encode()
signed = {**r, "issuerId":"ops", "signature":{"algorithm":"Ed25519","publicKeyHex":pub,
  "signatureHex":report_signer.sign(seed,msg).hex()}}
v = formats.verify_signed_receipt(signed, {"ops": pub}, NOW)
s.check("pinned signed receipt PASS", v["result"] == "PASS", v["detail"])
bad = clone(signed); bad["amount"] = "999.0000000"
bad["integrityDigest"] = formats.receipt_digest(bad)
v = formats.verify_signed_receipt(bad, {"ops": pub}, NOW)
s.check("resealed tampered receipt FAIL", v["result"] == "FAIL", v["detail"])
v = formats.verify_signed_receipt(signed, {}, NOW)
s.check("unpinned issuer INCONCLUSIVE", v["result"] == "INCONCLUSIVE", v["detail"])
v = formats.verify_signed_receipt(signed, {"ops":{"publicKeyHex":pub,"revokedAtMs":NOW-1}}, NOW)
s.check("revoked issuer FAIL", v["result"] == "FAIL", v["detail"])
leaf = hashlib.sha256(b"leaf").hexdigest(); sib = hashlib.sha256(b"sib").hexdigest()
root = hashlib.sha256(f"stellar-aegis/proof-network/node/v1\n{leaf}\n{sib}".encode()).hexdigest()
v = formats.verify_merkle_proof(leaf, [{"hash":sib,"position":"right"}], root, 0)
s.check("merkle proof PASS", v["ok"], v["detail"])
v = formats.verify_merkle_proof(leaf, [{"hash":sib,"position":"left"}], root, 0)
s.check("merkle wrong position FAIL", not v["ok"], v["detail"])
intent = {"sender":r["sender"],"destination":r["destination"],"asset":r["asset"],
          "amount":r["amount"],"memo":r.get("memo") or "","idempotencyKey":r.get("idempotencyKey")}
v = formats.verify_intent_binding(r, intent)
s.check("intent binding PASS", v["ok"], str(v["errors"]))
v = formats.verify_intent_binding(r, {**intent,"amount":"0.0000001"})
s.check("intent amount substitution FAIL", not v["ok"], str(v["errors"]))
s.finish()
