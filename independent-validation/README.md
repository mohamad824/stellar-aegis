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
cd stellar-praesidium && ./verify.sh
```

Requirements: `python3` >= 3.9. No `pip install`, no `npm install`,
no network. Expected: a SUMMARY table with `[PASS]`/`[FAIL]` per section, the exact commit hash, bundle `VERIFIED`, certificate `VERIFIED`, recovery/failover evidence `VERIFIED` (duplicateSettlement=0),
adversarial `11/11 suites PASS` (88 checks), blind seed cases
`80/80 PASS`, `RESULT: PASS`, exit 0, and fresh
`reports/rivf-report.json`, `reports/test-results.json`,
`reports/verification-results.json`, `reports/environment.json`.

`./reproduce.sh --full` additionally runs the main JS suite
(`npm ci && npm run judge:path && npm test`) when Node is present.

### Run it with your own seed (exact commands)

```bash
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium
git rev-parse HEAD
RIVF_SEED=<your-own-seed> ./verify.sh
python3 -m json.tool independent-validation/reports/test-results.json
python3 -m json.tool independent-validation/reports/rivf-report.json
```

Any seed string works (words, not just numbers); it is recorded
verbatim as `blindCases.raw.rawSeed` in `reports/test-results.json`,
together with the derived numeric `seed`, the per-check outcomes in
`blindCases.raw.checks`, and the unedited blind stdout in
`blindCases.output`. The same raw result is inside the signed
`reports/rivf-report.json`. Expected: `RESULT: PASS`, exit 0,
adversarial 11/11 suites (88 checks), blind 80/80 for your seed.
Publish your seed, the exact commit, the SUMMARY block, and the
reports diff — pass or fail. Until an outside reviewer does that,
every committed report here is author-run / operator-run, **not**
independent validation (reviewer 0, pilot 0).

## Layout

```
independent-validation/
├── README.md                  this file
├── VALIDATION-PROTOCOL.md     how to run, judge and publish a review
├── THREAT-MODEL.md            what this package can and cannot prove
├── reproduce.sh               one-command reproduction
├── adversarial/               11 attack suites (88 checks)
│   ├── replay-attack.test.py
│   ├── duplicate-settlement.test.py
│   ├── stale-leader.test.py
│   ├── split-brain.test.py
│   ├── forged-receipt.test.py
│   ├── horizon-disagreement.test.py
│   ├── invalid-signature.test.py
│   ├── network-partition.test.py
│   ├── recovery-acked-write.test.py
│   ├── signed-receipt-merkle-intent.test.py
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

## Stable evidence identity (pinned issuer)

Committed reports are sealed by the stable operator issuer
`praesidium-operator-2026`; its public key is published in
[`trusted-issuers.json`](trusted-issuers.json) with validity,
rotation and revocation windows. Pin that file **out-of-band**
(compare it through a channel the report author cannot rewrite)
before trusting a seal:

```bash
python3 verifier/independent-verifier/cli.py report \
  reports/rivf-report.json --trusted-issuers trusted-issuers.json
```

The private key is never in this repository. A signature proves
integrity and origin relative to the pinned key — **not that the
signed claims are true**; rerunning `./verify.sh` checks the claims.
Rotation: successor key gets its own `notBeforeMs`, the old issuer
gets `notAfterMs`; pre-rotation reports keep verifying, old-key
reports issued after the boundary are rejected. Revocation:
`revokedAtMs` + `compromisedSinceMs` reject reports issued inside
the compromise window. Judge runs without the operator key seal
ephemerally and are labelled `ephemeral-operator-run`.

## Recovery / failover evidence

`fixtures/recovery-evidence.json` demonstrates the combined check
(operator-run derived sample, labelled in the file): acknowledged
writes still present after recovery, duplicate settlement count 0,
stale leader fenced by epoch, leader change only with an epoch
bump, bundle verified against its anchored head.

```bash
python3 verifier/independent-verifier/cli.py recovery \
  fixtures/recovery-evidence.json --now-ms 1798117321323
```

Limit, explicit: two-VM chaos evidence is **not production HA**;
chassis/AZ anti-affinity is not guaranteed.

## Try additional attacks yourself

No secret or configuration needed. Each must flip the verdict to
FAIL/INVALID/UNKNOWN (exit non-zero), never VERIFIED:

1. Mutate any amount/hash in `fixtures/sample-evidence-bundle.json`
   and re-run the bundle CLI — expect INVALID.
2. Sign a certificate/report with your own fresh key and verify
   against `trusted-issuers.json` — expect rejection (unpinned).
3. Truncate the bundle or present it against a different
   `--expected-head` — expect INCOMPLETE/INVALID.
4. Add a stale-epoch write or a second leader in one epoch to the
   recovery fixture — expect INVALID.
5. Pick a blind seed the author never saw:
   `RIVF_SEED=<your-seed> ./verify.sh` from the repo root.

## RIVF

See [RIVF.md](RIVF.md) — reproducible independent verification framework, blind seed cases, sealed reports, and the public challenge.
