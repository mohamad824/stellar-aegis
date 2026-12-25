"""Shared harness for the adversarial suite (stdlib only).

Builds well-formed receipts/bundles with the independent verifier's
own format functions, then each test attacks them. A test passes only
when the attack is rejected with the expected verdict -- a silently
accepted attack is a FAIL, printed as such.
"""
import copy
import importlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "verifier"))
formats = importlib.import_module("independent-verifier.formats")

NOW = 1_798_117_321_323
NETWORK = formats.NETWORK_PASSPHRASES["testnet"]
SENDER = "GDJEHHB2ZSHBCEDPSMW6ESQXO4W7ECT2A7VRHKHIPEYW6NXMTVSA37XJ"
DEST = "GAVTVU3IPSDNLUYVG6BKZR7QAV5F4WQUXXRFFPL2LK3OFMNSFFK6BQGP"
TX = "01352c1cbae2ec1ffbb11472a2f69eff4695032512323bc49c2e86d924fa3133"


def make_receipt(**overrides):
    receipt = {
        "paymentId": "pay-0001", "sender": SENDER, "destination": DEST,
        "asset": "XLM", "amount": "5.0000000", "memo": "adv",
        "idempotencyKey": "adv-1", "preflightVerdict": "GO",
        "finalGateResult": "READY FOR HUMAN SIGNING", "status": "VERIFIED",
        "transactionHash": TX, "operationIndex": 0, "ledger": 6418737,
        "ledgerVerificationResult": "proven", "recoveryActions": [],
        "reconciliationResult": "matched",
        "issuedAtMs": NOW - 1000, "evidenceFetchedAtMs": NOW - 2000,
        "evidenceFreshnessMs": 600_000,
    }
    receipt.update(overrides)
    receipt["integrityDigest"] = formats.receipt_digest(receipt)
    return receipt


def make_bundle(receipts, exported_at_ms=NOW):
    prev = formats.genesis_digest(NETWORK)
    entries = []
    for seq, receipt in enumerate(receipts):
        chain = formats.chain_digest(NETWORK, seq, prev,
                                     receipt["integrityDigest"])
        entries.append({"seq": seq, "prevDigest": prev,
                        "chainDigest": chain, "receipt": receipt})
        prev = chain
    return {"format": "stellar-aegis/evidence-bundle/v1",
            "network": NETWORK, "exportedAtMs": exported_at_ms,
            "receiptCount": len(receipts), "headDigest": prev,
            "receipts": entries}


def load_fixture(name):
    with open(ROOT / "fixtures" / name, encoding="utf-8") as fh:
        return json.load(fh)


class Suite:
    def __init__(self, name):
        self.name = name
        self.checks = []

    def check(self, label, condition, detail=""):
        self.checks.append({"label": label, "pass": bool(condition),
                            "detail": detail})
        print(f"  {'PASS' if condition else 'FAIL'}  {label}"
              + (f" — {detail}" if detail and not condition else ""))
        return bool(condition)

    def finish(self):
        passed = sum(1 for c in self.checks if c["pass"])
        total = len(self.checks)
        print(f"{self.name}: {passed}/{total} PASS")
        return 0 if passed == total else 1


def clone(obj):
    return copy.deepcopy(obj)
