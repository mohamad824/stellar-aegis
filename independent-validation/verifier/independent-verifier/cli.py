#!/usr/bin/env python3
"""CLI for the independent verifier (stdlib only, no main-code imports).

Usage:
  python3 cli.py bundle <bundle.json> [--expected-head HEX]
                     [--expected-count N] [--expected-network testnet|public]
                     [--now-ms MS]
  python3 cli.py certificate <cert.json> --trusted-issuers <issuers.json>
                     [--now-ms MS]
  python3 cli.py receipt <receipt.json>
  python3 cli.py recovery <recovery-evidence.json> [--now-ms MS]

Exit 0 only when the verdict is VERIFIED; 1 otherwise; 2 on usage/IO
errors. The JSON verdict always carries the honest-limit disclaimer.
"""
import argparse
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import importlib

_pkg = importlib.import_module("independent-verifier")
formats = importlib.import_module("independent-verifier.formats")


def _load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="kind", required=True)

    p_bundle = sub.add_parser("bundle")
    p_bundle.add_argument("file")
    p_bundle.add_argument("--expected-head")
    p_bundle.add_argument("--expected-count", type=int)
    p_bundle.add_argument("--expected-network")
    p_bundle.add_argument("--now-ms", type=int)

    p_cert = sub.add_parser("certificate")
    p_cert.add_argument("file")
    p_cert.add_argument("--trusted-issuers",
                        help="JSON file mapping issuerId -> publicKeyHex; "
                             "defaults to a trustedIssuers object embedded "
                             "beside the certificate (fixture convenience; "
                             "pin out-of-band for real use)")
    p_cert.add_argument("--now-ms", type=int)

    p_receipt = sub.add_parser("receipt")
    p_receipt.add_argument("file")
    for name in ("fencing", "settlement", "report", "recovery", "signed-receipt", "merkle", "intent-binding"):
        pp = sub.add_parser(name); pp.add_argument("file")
        pp.add_argument("--now-ms", type=int)
        if name in ("report", "signed-receipt"):
            pp.add_argument("--trusted-issuers",
                            help="JSON file mapping issuerId -> "
                                 "publicKeyHex, pinned out-of-band; "
                                 "without it the report is rejected")

    args = parser.parse_args(argv)
    now_ms = getattr(args, "now_ms", None) or int(time.time() * 1000)
    try:
        doc = _load(args.file)
    except (OSError, json.JSONDecodeError) as exc:
        print(json.dumps({"status": "UNVERIFIED", "ok": False,
                          "errors": [f"cannot read {args.file}: {exc}"]},
                         indent=2))
        return 2

    if args.kind == "bundle":
        verdict = formats.verify_bundle(
            doc, now_ms, expected_head=args.expected_head,
            expected_count=args.expected_count,
            expected_network=args.expected_network)
        print(json.dumps(verdict, indent=2))
        return 0 if verdict["ok"] else 1
    if args.kind == "certificate":
        cert = doc.get("certificate", doc) if isinstance(doc, dict) else doc
        trusted = None
        if args.trusted_issuers:
            try:
                trusted = _load(args.trusted_issuers); trusted = trusted.get("issuers", trusted) if isinstance(trusted, dict) else trusted
            except (OSError, json.JSONDecodeError) as exc:
                print(json.dumps({"result": "INVALID",
                                  "reasons": [f"cannot read trusted issuers: {exc}"]},
                                 indent=2))
                return 2
        elif isinstance(doc, dict):
            trusted = doc.get("trustedIssuers")
        verdict = formats.verify_certificate(cert, trusted, now_ms)
        verdict["disclaimer"] = formats.DISCLAIMER
        print(json.dumps(verdict, indent=2))
        return 0 if verdict["result"] == "VERIFIED" else 1
    if args.kind == "fencing":
        verdict = formats.verify_fencing_log(doc.get("entries", doc) if isinstance(doc, dict) else doc,
                                             doc.get("ackedIds") if isinstance(doc, dict) else None)
        print(json.dumps(verdict, indent=2)); return 0 if verdict["ok"] else 1
    if args.kind == "settlement":
        verdict = formats.verify_settlement_proof(doc.get("receipt", {}), doc.get("observations", []))
        print(json.dumps(verdict, indent=2)); return 0 if verdict["verdict"] == "SETTLED" else 1
    if args.kind == "report":
        trusted = None
        if args.trusted_issuers:
            try:
                trusted = _load(args.trusted_issuers); trusted = trusted.get("issuers", trusted) if isinstance(trusted, dict) else trusted
            except (OSError, json.JSONDecodeError) as exc:
                print(json.dumps({"status": "INVALID", "ok": False,
                                  "errors": [f"cannot read trusted issuers: {exc}"]},
                                 indent=2))
                return 2
        verdict = formats.verify_report(doc, now_ms,
                                        trusted_issuers=trusted)
        print(json.dumps(verdict, indent=2)); return 0 if verdict["ok"] else 1
    if args.kind == "recovery":
        verdict = formats.verify_recovery_evidence(doc, now_ms)
        print(json.dumps(verdict, indent=2)); return 0 if verdict["ok"] else 1
    if args.kind in ("signed-receipt", "merkle", "intent-binding"):
        if args.kind == "merkle":
            verdict = formats.verify_merkle_proof(doc.get("leafHash"), doc.get("steps", []),
                doc.get("merkleRoot"), doc.get("index"))
        elif args.kind == "intent-binding":
            verdict = formats.verify_intent_binding(doc.get("receipt", {}), doc.get("intent", {}))
        else:
            trusted = None
            if getattr(args, "trusted_issuers", None):
                trusted = _load(args.trusted_issuers)
                trusted = trusted.get("issuers", trusted) if isinstance(trusted, dict) else trusted
            elif isinstance(doc, dict):
                trusted = doc.get("trustedIssuers")
            verdict = formats.verify_signed_receipt(doc.get("receipt", doc), trusted, now_ms)
        print(json.dumps(verdict, indent=2)); return 0 if verdict["ok"] else 1
    receipt = doc.get("receipt", doc) if isinstance(doc, dict) else doc
    ok, detail = formats.verify_receipt(receipt)
    print(json.dumps({"status": "VERIFIED" if ok else "INVALID", "ok": ok,
                      "detail": detail, "disclaimer": formats.DISCLAIMER},
                     indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
