# Test results — Stellar Aegis

Operator-run results, **not independent validation**: no independent
reviewer, no security audit, customer pilot 0 (24 Dec 2026).
Machine-readable companion:
[docs/INDEPENDENT-VALIDATION.json](docs/INDEPENDENT-VALIDATION.json).
Reviewer package: [docs/INDEPENDENT-VALIDATION.md](docs/INDEPENDENT-VALIDATION.md).

## Latest run (clean-clone validation + CodeQL stack-trace fix)

- Date: 24 Dec 2026, 19:50 WIB (2026-12-24T12:50Z)
- Commit validated: `fec9863` (CodeQL `js/stack-trace-exposure`
  fix on top of Task C `39e09f4`; Task C started at `feea156`,
  base before it `345bd66`)
- Method: fresh `git clone https://github.com/mohamad824/stellar-aegis`
  into an empty directory, then `npm ci` (42 packages, lockfile-exact),
  `npm test`, `cargo test --manifest-path rust/Cargo.toml` — no
  pre-existing `node_modules` or build cache carried over.
- Environment: local VM, Node v24.22.1, npm 10.9.4, cargo 1.100.1
  (`~/.cargo/bin`), offline fixtures — no live Horizon, no keys,
  nothing signed or submitted. Operator-run clean clone, still
  **not independent validation**.

| Suite | Command | Result |
|---|---|---|
| JS (all) | `npm test` | **67 pass / 0 fail / 0 skipped** (66 at Task C; +1 REST stack-trace-exposure regression) |
| JS signing + recovery states | `node --test test/signing-and-recovery-states.test.mjs` | **21 pass / 0 fail** |
| Rust kernel | `cargo test --manifest-path rust/Cargo.toml` | **43 pass / 0 fail** (evidence_verifier 10, final_hardening 7, kernel 20, p0_regression 2, signing_recovery_states 4) |
| Rust format | `cargo fmt --manifest-path rust/Cargo.toml -- --check` | clean |
| Rust lint | `cargo clippy --manifest-path rust/Cargo.toml --all-targets -- -D warnings` | clean |
| Demo (simulated) | `node bin/aegis.mjs demo` | runs; labelled SIMULATED, nothing signed/submitted/settled |
| PostgreSQL integration | `AEGIS_PG_URL=postgres://... cargo test --manifest-path rust/Cargo.toml --features postgres` | **not run in this local verification** (no PostgreSQL server in this environment). 13 tests in `rust/tests/postgres_store.rs`, run in CI against a real server. Do not read this table as a local PG pass. |

## What the Task C tests prove

Signing (`test/signing-and-recovery-states.test.mjs`):

- Control: untampered reserved plan passes, authorizes one signing.
- Tamper after validation rejected: destination, amount (up/down by
  1 stroop), asset, memo changed/dropped.
- Smuggled operations rejected: second payment, `accountMerge`,
  `setOptions` signer, `manageData`.
- Account binding: envelope source ≠ signer, payout sender ≠ signer,
  missing signer.
- Sequence binding: envelope sequence ≠ `sequenceUsed+1`, stale
  account sequence, missing sequence metadata (UNVERIFIED).
- Network binding: testnet plan fails mainnet-pinned gate and vice
  versa; relabeling the plan passphrase does not help.
- Fee binding: inflated fee rejected; explicit operator cap passes.
- Already-signed and fee-bump envelopes refused as fresh handoffs;
  malformed XDR fails closed.
- Reservation binding: none / forged / duplicated / other-plan /
  settled reservation ID, no guard — all DO NOT SIGN.
- No bypass: forged `{ok:true}`, JSON-serialized verdict, tampered
  envelope at the wallet, missing authorization — wallet never called.
- Duplicate signing: same envelope refused under a re-issued
  authorization; concurrent attempts yield exactly one signing;
  wallet failure burns the envelope fail-closed.
- Wallet network pin mismatch refused; empty/XDR-less plans never
  pass vacuously; duplicate envelope/sequence inside a plan refused;
  recovery-plan trustline + reissue envelopes bind, tampered
  trustline asset refused.

Recovery states (JS + Rust mirror `rust/tests/signing_recovery_states.rs`, 4 tests):

- Six states explicit: NOT_SUBMITTED / SUBMITTED / PENDING /
  CONFIRMED / FAILED / UNKNOWN.
- Uncertain never CONFIRMED: lookup error, not-found without
  maxTime, unknown-if-submitted, hash mismatch, successful tx with
  wrong-amount / missing / ambiguous / wrong-memo operation evidence,
  record without `successful` flag — all UNKNOWN, never retryable.
  Ambiguous identical operations confirm only with a bound index.
- Tracker: legal path to CONFIRMED, duplicate submission refused,
  terminal states sticky, UNKNOWN holds until ledger proof or proven
  expiry, no path back to NOT_SUBMITTED, bare observation cannot
  confirm/fail.
- Detector legacy statuses map onto explicit states.

Bugs found by these tests and fixed in the same change: duplicate
supplied reservation IDs passed the gate; a plan without `steps`
crashed the gate instead of failing closed; `buildUnsigned` used
`100 * ops` as the SDK *base* fee (quadratic overpay on multi-op
plans) — now base fee 100/op.

## Pre-existing suites (unchanged claims, re-run above)

Property tests (deterministic seeds), XDR fuzz corpus (500 mutations),
adversarial gate/recovery/settlement/receipt tests, fault injection,
replay/idempotency, 100-payment recovery simulation, receipt
cross-language digest vector, REST/MCP/SDK surface tests — all inside
the 67 JS / 43 Rust counts above. PostgreSQL races/settlement/
partition simulation: CI-only in this verification (see table).

## Reproduce

```
git clone https://github.com/mohamad824/stellar-aegis
cd stellar-aegis
npm ci && npm test
cargo test --manifest-path rust/Cargo.toml
cargo fmt --manifest-path rust/Cargo.toml -- --check
cargo clippy --manifest-path rust/Cargo.toml --all-targets -- -D warnings
node bin/aegis.mjs demo   # simulated; no network/keys/signing
```

Publish your result — pass or fail — with the exact commit and
outputs. That publication is the independent validation this project
does not yet have.

## TOP5 upgrade results (24 Dec 2026, operator-run)
- JS 88/88 (`npm test`), Rust 48/48 (`cargo test`), fmt/clippy
  (-D warnings, postgres feature) clean, rustdoc clean.
- New: top5-assurance 12, top5-adversarial 7, top5-parity 2 (JS);
  Rust top5_parity 5 incl. 1,000-case property sweep.
- PostgreSQL suite incl. new PG CHAIN NO-FORK marker runs in CI
  against real PostgreSQL (not run locally: no PG/docker on this VM).
- Testnet 5 scenarios hashes re-verified on Horizon; chain verifier
  CLI exit 0 on docs/TESTNET-EVIDENCE.json.
- npm audit endpoint error locally (network); CI dependency-audit job
  is authoritative. No independent reviewer; pilot 0.

Clean-clone (workspace clone, npm ci): JS 88/88, Rust 48/48. First attempt in /tmp failed from tmpfs disk-full, not code.
