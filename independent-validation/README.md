# Independent validation package — Stellar Praesidium

**Secure Every Payment. Recover Every Failure.**

This directory is the package an outside reviewer runs to check
Stellar Praesidium's evidence formats **without trusting or importing
the main implementation**. The verifier is pure Python (standard
library only), written separately from the JavaScript/Rust code: it
re-derives the receipt canonicalization, bundle hash chain,
certificate digest and Ed25519 signature check from the format
descriptions, so a bug — or a lie — in the main code cannot
rubber-stamp itself.

Status, stated plainly (25 Dec 2026): **no independent reviewer has
run this yet.** Customer pilot: 0. Traction: 0. Everything in
`reports/` so far is operator-run. If you run this package, publish
the result — pass or fail — with the exact commit and unedited
output. That publication is the independent validation this project
does not yet have.

## One command (clean clone)

```bash
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium/independent-validation
./reproduce.sh
```

Requirements: `python3` >= 3.9. No `pip install`, no `npm install`,
no network. Expected: bundle `VERIFIED`, certificate `VERIFIED`,
adversarial `10/10 suites PASS` (67 checks), blind seed cases
`80/80 PASS`, `RESULT: PASS`, exit 0, and fresh
`reports/rivf-report.json`, `reports/test-results.json`,
`reports/verification-results.json`, `reports/environment.json`.

`./reproduce.sh --full` additionally runs the main JS suite
(`npm ci && npm run judge:path && npm test`) when Node is present.

## Layout

```
independent-validation/
├── README.md                  this file
├── VALIDATION-PROTOCOL.md     how to run, judge and publish a review
├── THREAT-MODEL.md            what this package can and cannot prove
├── reproduce.sh               one-command reproduction
├── adversarial/               10 attack suites (67 checks)
│   ├── replay-attack.test.py
│   ├── duplicate-settlement.test.py
│   ├── stale-leader.test.py
│   ├── split-brain.test.py
│   ├── forged-receipt.test.py
│   ├── horizon-disagreement.test.py
│   ├── invalid-signature.test.py
│   ├── network-partition.test.py
│   ├── recovery-acked-write.test.py
│   └── tampered-evidence.test.py
├── blind/                     seed-generated blind cases (80/seed)
├── verifier/
│   └── independent-verifier/  pure-Python verifier (stdlib only)
│       ├── cli.py             bundle / certificate / receipt CLI
│       ├── formats.py         receipt, bundle, certificate, dual-source
│       └── ed25519.py         RFC 8032 verification, no signing code
├── fixtures/                  operator-run sample bundle + certificate
└── reports/                   generated JSON results + environment
```

## Verify your own evidence

```bash
python3 verifier/independent-verifier/cli.py bundle <bundle.json> \
  --expected-head <anchored-head-hex> --expected-count <n> \
  --expected-network testnet
python3 verifier/independent-verifier/cli.py certificate <cert.json> \
  --trusted-issuers <issuers.json>   # issuerId -> publicKeyHex, pinned
python3 verifier/independent-verifier/cli.py receipt <receipt.json>
```

Exit 0 only on `VERIFIED`. Pin `--expected-head` and issuer keys
**out-of-band** (a separate channel from the evidence itself): a
fully rewritten bundle or a self-embedded issuer key proves nothing,
and the verifier says so instead of passing it.

## Honest limits

- `VERIFIED` means the exported evidence is internally consistent,
  complete against its declared/anchored head, correctly bound and
  fresh. A receipt is **not proof of payment** — the ledger
  transaction is; the verifier lists each hash for independent
  Horizon/explorer checking.
- Adversarial suites here attack the **evidence and protocol
  invariants**. Live-system behaviour (PostgreSQL chaos, two-VM
  failover, testnet pilot) is evidenced elsewhere in the repo and is
  not re-proven by this package.
- An ephemeral Ed25519 seal **does not prove identity**: anyone can
  generate a fresh key and sign anything with it. The signature is
  proof of integrity relative to that key only — that the report
  was not altered after signing — never proof that its claims are
  true or that a named party produced it. For a seal to mean
  anything, the public key must be published and pinned through an
  independent, out-of-band channel before the report is trusted;
  `reproduce.sh` prints its ephemeral public key for exactly that
  pinning, and the verifier rejects unpinned issuers.
- Fixtures are operator-run samples (ephemeral signing key,
  discarded). They prove cross-language format agreement, not a real
  issuer or a real pilot.

## RIVF

See [RIVF.md](RIVF.md) — reproducible independent verification framework, blind seed cases, sealed reports, and the public challenge.
