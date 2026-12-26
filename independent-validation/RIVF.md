# Reproducible Independent Verification Framework (RIVF)

Goal: anyone can audit Praesidium's security claims **without trusting
the author** — and without needing to be an official reviewer. This
does **not** make the author-run results "independent validation":
until an outside party publishes their own run, status remains
**PARTIALLY VALIDATED, reviewer 0, pilot 0**.

## One command (clean environment)

```sh
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium/independent-validation
./reproduce.sh            # python3 stdlib only, no network, no main code
RIVF_SEED=<your-own-seed> ./reproduce.sh   # blind cases the author never saw
./reproduce.sh --full     # also main JS suite (needs node/npm)
```

Writes `reports/rivf-report.json` (Ed25519-signed by the run's issuer (ephemeral unless PRAESIDIUM_REPORT_SEED_HEX is set); verify with the issuer public key pinned out-of-band:
`python3 verifier/independent-verifier/cli.py report reports/rivf-report.json --trusted-issuers pinned.json`),
`test-results.json`, `verification-results.json`, `environment.json`
(compiler versions, OS, dependencies, config/seed, commit SHA, results).

## What the separate verifier checks

Pure-Python re-implementation (`verifier/independent-verifier/`, no
main-code imports): Ed25519 signature vs pinned issuer, receipt
integrity digest, hash-chain linkage/head, sequence contiguity,
fencing epoch (stale leader rejected; one epoch has exactly one leader), replay/duplicate settlement,
settlement proof (VERIFIED receipt **and** ≥2 independent ledger
sources agreeing, every observation bound to the receipt's exact transactionHash and operationIndex; anything less = UNKNOWN, fail-closed), and report Ed25519 signature vs pinned issuer, all-results-PASS, integrity/freshness (altered-and-resealed reports are rejected). Forged, modified, incomplete (INCOMPLETE) and
expired (EXPIRED) evidence are detected and never VERIFIED.

## Adversarial suite (11 classes) + blind cases

`adversarial/`: forged-receipt, replay-attack, duplicate-settlement,
stale-leader, split-brain, network-partition, horizon-disagreement,
invalid-signature, tampered-evidence, recovery-acked-write,
signed-receipt-merkle-intent.
`blind/blind_cases.py`: seed-generated cases (not internal fixtures,
not unit-test repeats); pick your own seed — any string:
`RIVF_SEED=<your-own-seed> ./verify.sh` from the repo root. The raw
result (your exact seed string, derived numeric seed, per-check
outcomes, unedited stdout) is recorded in
`reports/test-results.json` under `blindCases.raw` /
`blindCases.output` and inside the signed `reports/rivf-report.json`;
inspect with `python3 -m json.tool reports/test-results.json`.

## Before / after (25 Dec 2026)

| | Before | After |
|---|---|---|
| Attack classes | 6 suites; 32 checks at that stage (historical) | 11 suites, 88 checks |
| Blind seed cases | none | 80 checks/seed, any seed |
| Verifier scope | receipt/bundle/cert/dual-source | + sequence, fencing epoch, settlement proof, report integrity/expiry |
| Environment record | python/platform/commit | + compilers, OS, dependencies, config/seed |
| Report | 3 JSON files | + sealed `rivf-report.json`, independently verifiable |
| External challenge | none | public GitHub issue (see README) |

## Claims proven / not proven

Proven (operator-run, reproducible): evidence integrity rules above
reject the 11 attack classes and blind mutations; reports detect
alteration/expiry. **Not proven:** independent external validation
(reviewer 0), customer pilot (0), production high availability (two
VMs ≠ production HA), payment settlement from receipts alone (ledger
hash must be checked on Horizon), mainnet readiness.
