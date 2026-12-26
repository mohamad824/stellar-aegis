# Audit Baseline — Stellar Praesidium (25 Dec 2026, base `f63df66`)

> **HISTORICAL — superseded snapshot** (base `f63df66`). Statements below describe that stage only and are not current claims; current signing scope is A/B/C in SECURITY.md and current counts are in TEST-RESULTS.md.

Operator-run baseline for an outside auditor. This is **not an audit
result**: customer pilot is 0, independent reviewer is 0, there is no
security audit, traction is 0 stars / 0 forks (see CLAIMS.md). Every
number below is reproducible from this repo; anything not reproduced
is labelled unverified. Companion: AUDIT/BASELINE.md (earlier phase
baseline at `730373b`), docs/INDEPENDENT-VALIDATION.md (reviewer
package), THREAT-MODEL.md, SECURITY-GAP-ANALYSIS.md.

## Scope inventoried

| Surface | Size at `f63df66` | Notes |
|---|---:|---|
| JS source `src/` (+ engines/stores) | ~5,715 lines | Horizon/XDR transport + decision mirrors |
| Rust kernel `rust/src/` | ~5,471 lines | Authoritative decision core; zero mandatory deps, optional `postgres` feature |
| Tests `test/` + `rust/tests/` | ~6,764 lines | JS 132 passing at `f63df66` per TOP-5-READINESS-REPORT.md; Rust 57/57; PostgreSQL suites run in CI only (skipped locally without `AEGIS_PG_URL`) |
| Runtime deps | 2 | `@stellar/stellar-sdk` 17.4.0, `stellar-gatecheck` 2.1.7; `axios` pinned via override; `pg` dev-only |
| Entry points | `bin/aegis.mjs`, `bin/aegis-verify.mjs`, `bin/aegis-mcp.mjs`, REST (`src/rest.mjs`), `index.html`/`verify.html` | Decision/read only; no sign/submit endpoint |
| CI | test, dependency-audit, fuzz-regression, rust-kernel, rust-postgres, parity-differential, multiserver-sim, CodeQL | `.github/workflows/ci.yml` |

## Verified (operator-run, reproducible)

- **Exactly-once reservation**: `UNIQUE(sender, idempotency_key)` in
  PostgreSQL; 8/32/100-client and multi-process races in CI produce
  exactly one winner. Single-server simulation, not multi-host proof.
- **Final gate**: `verifyBeforeSigning` binds XDR bytes to the plan
  under a pinned network passphrase; one-time in-process signing
  authorization; tampered/substituted envelopes and forged verdicts
  refused (`test/signing-and-recovery-states.test.mjs`).
- **Signature surfaces** (`src/top5.mjs`): Payment Firewall
  (allowlists/limits/velocity/approvals), Recovery Autopilot
  (UNKNOWN never blind-retried), Proof-of-Payment Certificate
  (digest-bound, destination hashed), intent inspection + fingerprint,
  deterministic threat detection. Composed end-to-end in
  `demo/elite-demo.mjs` (offline simulation, labelled as such).
- **Evidence**: canonical SHA-256 receipt + replay registry, hash
  chain, bundle verifier classifying
  VERIFIED/INVALID/INCOMPLETE/EXPIRED/UNVERIFIED; JS-built sample
  bundle verifies in Rust and in the stdlib-only Python tool
  (`tools/verify_evidence.py`).
- **Parity**: 1,200 deterministic Rust↔JS decision vectors
  (`test-vectors/parity-vectors.json`, CI `parity-differential`).
- **Testnet**: 10 scenarios in docs/TESTNET-EVIDENCE-10.json — real
  testnet hashes where a transaction was involved; S4/S9/S10 parts are
  local-guard/fault-injection and labelled per scenario. Testnet only,
  ephemeral accounts.
- **Performance**: local decision cost measured in
  docs/BENCHMARKS-ELITE.md (firewall/certificate/XDR inspect) and
  docs/BENCHMARKS-TOP5.md. Single shared VM; not capacity proof.

## Unverified / absent (stated plainly)

- No customer pilot, no independent reviewer, no security audit, no
  production deployment, no mainnet value moved.
- Multi-host production behaviour, physical partition/failover, and
  async-replication data-loss window are simulated or documented, not
  proven (docs/INDEPENDENT-VALIDATION.md §9).
- Horizon is trusted for ledger evidence; no built-in cross-check of
  independent Horizon instances.
- Signing authorization and duplicate-signing burn are in-process
  only; a second process must re-run the gate.
- Certificate digest is integrity, not a signature: anyone can issue
  a well-formed certificate (see SECURITY-GAP-ANALYSIS.md G1).
- Freighter/live-wallet extension path not proven end-to-end.

## Reproduce

```sh
npm ci && npm test
cargo test --manifest-path rust/Cargo.toml
node demo/elite-demo.mjs            # simulation, exit 0 = all assertions hold
node scripts/bench-elite.mjs        # local latency percentiles
python3 tools/test_verify_evidence.py
python3 tools/verify_evidence.py docs/sample-evidence-bundle.json \
  --now-ms 1798117320323            # sample inside its freshness window
```

PostgreSQL suites need `AEGIS_PG_URL` (CI provides a real server and
requires EXECUTED markers so they cannot silently skip there).

## Baseline judgement

The codebase is unusually evidence-dense for its stage: claims map to
tests (CLAIMS.md), limits are written next to the claims, and the
fail-closed invariants are exercised adversarially. The baseline risk
is not missing tests — it is that **no one outside the operator has
run any of it**: pilot 0 and reviewer 0 remain the highest-impact
gaps, ahead of any code change.
