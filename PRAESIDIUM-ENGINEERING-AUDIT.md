# Praesidium Engineering Audit — 25 Dec 2026 (HISTORICAL baseline)

> Current canonical evidence (26 Dec 2026): anchor `9797949`,
> JS 569 pass / 0 fail / 31 skipped, Rust 62 pass / 0 fail — see
> TEST-RESULTS.md and docs/FINAL-CONSISTENCY-RELEASE-20261226.md.
> Counts below are the dated 25 Dec baseline, not current results.

Baseline recorded before this upgrade's code change: commit `868bf7c`,
JS `npm test` 448 pass / 0 fail / 18 skipped (466 tests, 156 s).
Pilot 0, independent reviewer 0, NOT production-ready. Video held,
BUIDL not submitted by this work.

## Architecture map
Rust kernel (`rust/src`: assurance, gate, guard, recovery, settlement,
evidence, receipt, verdict, pg_store) owns deterministic decisions.
JavaScript (`src/`) owns Stellar SDK/Horizon/XDR/transport, REST/MCP,
dashboard. PostgreSQL stores idempotency/recovery; Soroban anchor is
testnet evidence anchoring, not settlement. Signing/custody/submission
stay outside Praesidium.

## Findings
1. FIXED (this upgrade): evidence verifier returned VERIFIED for an
   internally consistent bundle with no externally anchored head. A
   fully rewritten bundle passes every internal check, so that verdict
   overstated trust. Now UNANCHORED (ok=false) unless `expectedHead`
   from a separate channel matches. Regression tests updated in
   `test/verifier.test.mjs`; benchmark passes its bundle head.
2. Duplicate/legacy surface: ~140 docs, several overlapping reports
   (FINAL-*, TOP5-*, ELITE-*). Mitigation: docs/INDEX.md is canonical;
   docs-consistency gate pins counts/claims. Not deleted blindly —
   evidence history.
3. State machine invariants (UNKNOWN != CONFIRMED, no auto-reissue,
   settlement needs hash+operationIndex, stale validation cannot
   authorize signing) are enforced in `src/recovery-machine.mjs`,
   `src/stores/postgres-recovery.mjs`, signing gate burn registry,
   with tests in signing-and-recovery-states / top5 suites.
4. Persistence honesty: single-process, multi-process, multi-client,
   physical multi-VM (two GitHub VMs) are tested separately; no
   production multi-host guarantee is claimed.
5. Simulations are labelled SIMULATED (demo:core); testnet evidence is
   operator-run with refetchable hashes (docs/END-TO-END-VALIDATION.md).
6. CI: 18 workflows (CI, CodeQL, rust-quality, differential, docs,
   supply-chain, multihost, performance...). Skipped JS tests (18) are
   environment-gated (PostgreSQL/network), reported, never hidden.
