# BUIDL draft — STELLAR PRAESIDIUM (NOT submitted)

<!-- docs-consistency: v1
status: current
commit: d8b4a51
timestamp: 2026-12-26
reproduction: npm run judge:path (judge path); currency checked by node scripts/docs-consistency.mjs
result: synchronized to anchor d8b4a51; JS 602 pass / 0 fail / 31 skipped, Rust 62 pass / 0 fail operator-run; pilot 0, no independent reviewer; video held, NOT submitted
validation: operator-run
-->

Name: Stellar Praesidium
Headline: Never Lose Track of a Stellar Payout.
Description: Never Lose Track of a Stellar Payout. Payment Assurance Infrastructure for marketplace payout operators: prevent duplicate payouts, recover UNKNOWN outcomes, verify settlement with ledger-backed evidence.
Tagline: Secure Every Payment. Recover Every Failure.
Positioning: Payment Assurance Infrastructure
Version: 0.2.0
Repo: https://github.com/mohamad824/stellar-praesidium
Demo: https://mohamad824.github.io/stellar-praesidium/
Judge path: `npm run judge:path` — 4 stages, one offline run (payment succeeds, duplicate rejected, UNKNOWN resolved without reissue, failure repaired); local simulation labelled, real testnet evidence referenced not contacted; exit 0 only on 4/4 PASS.
JS suite: 602 pass / 0 fail / 31 skipped (PostgreSQL suites run in CI)
Video: held by Zul (not attached, not submitted)

GateCheck + SettleBack = Stellar Praesidium

- Praesidium Validate — GateCheck engine: preflight verdict GO/RISKY/WILL FAIL
  with reasons, unsigned repair before sending.
- Praesidium Execute — payment execution as unsigned handoff: anti-duplicate
  reservation and final gate verifyBeforeSigning; Praesidium never signs or
  submits, execution is the operator's human signer. No custody, no keys.
- Praesidium Recover — SettleBack engine: monitor, diagnose per operation,
  unsigned recovery plan, one-to-one reconciliation after failure.
- Praesidium Verify — cryptographic evidence: receipt binding verdict, gate,
  recovery and reconciliation, claims mapped to reproducible evidence.

Rust is the main engine (decision kernel: verdict, reservation, final
gate, diagnosis/recovery decision, fee-bump pricing; Rust kernel 62/62, PostgreSQL suites JS 16/16 + Rust 15/15 in CI (verified settlement, concurrent races, resilience), JS suite: 602 pass / 0 fail / 31 skipped locally incl. staged recovery/receipt integrity/property/fault/replay, P3 wallet/Soroban/x402/PSP/MCP adapters, CI).
Distinct from the two submitted entries: GateCheck prevents, SettleBack
recovers, Praesidium is the combined Payment Assurance Infrastructure.
SDP: adapter tested against an actual SDP 7.2.0 testnet deployment (operator-run local, 25 Dec 2026; payment SUCCESS ledger 6434451, smoke ledger-verified 1/1) — not a third-party tenant, not production.
Honest limits: pilot zero, no independent reviewer/validation/audit, traction 0/0,
production multi-host deployment not proven (two separate GitHub-hosted VMs proven 16/16; anti-affinity chassis/AZ not guaranteed, not production HA),
Execute is unsigned handoff only, not self-execution.
Submit only after Zul preview + explicit confirmation.

## Fase 6–11 update (draft only — NOT submitted, video held by Zul)
- 10,000 shared Rust↔JS parity vectors, differential, CI-gated.
- Independent verifier: VERIFIED/INVALID/INCOMPLETE/EXPIRED/
  UNVERIFIED, head/binding/ledger links/network, duplicate/missing/
  tamper/replay; sample receipt + bundle downloads. Internal receipt
  is explicitly not proof of payment.
- 10-scenario real testnet demo; all 6 proven settlements
  reservation-bound with evidence digest (legacy 5-scenario evidence
  kept, its 2 unbound settlements flagged by the verifier).
- Dashboard/simulator/portal run the production engine in-browser;
  outcomes computed live, never hardcoded.
- Testing: JS/Rust/PostgreSQL/parity/property/fuzz/adversarial/race/
  crash/audit/CodeQL/clean-clone (TEST-RESULTS.md exact numbers).
- Honest limits unchanged: pilot 0, no independent reviewer/audit,
  traction 0/0, not production-ready, two-VM chaos proven but not production HA.
- Submit only after Zul preview + explicit confirmation. No video
  attached in this package.

## Final hardening update (25 Dec 2026, draft only — NOT submitted)
- RIVF independent verification: `./verify.sh` one command, Python-only
  verifier, adversarial 11/11 suites (88 checks), blind seed cases 80/80, signed report
  pinned to stable issuer; public challenge issue #9. Reviewer still 0.
- Operator journey: `npm run operator -- payouts.csv --sender G...` CSV ->
  SAFE/WARNING/BLOCKED/UNVERIFIED -> reserve -> unsigned XDR -> final gate
  -> report (docs/OPERATOR.md). 100-payment testnet workflow PASS,
  100/100 settled exactly once, fresh run 25 Dec 2026.
- Live demo: https://mohamad824.github.io/stellar-praesidium/live.html
  Judge page: https://mohamad824.github.io/stellar-praesidium/judge.html
- Video: held by Zul, not attached. Submit only after Zul preview +
  explicit confirmation. Deadline 30 Dec 2026 03:00 WIB.

## Final competition hardening update (counts re-synced 26 Dec 2026 to anchor d8b4a51, draft only — NOT submitted)
- Canonical workflow: VALIDATE → AUTHORIZE → EXECUTE (unsigned
  handoff) → MONITOR/RECONCILE → RECOVER → VERIFY. GateCheck +
  SettleBack = Stellar Praesidium.
- Numbers: JS suite: 602 pass / 0 fail / 31 skipped; Rust 62 pass /
  0 fail; Rust↔JS parity 10,000 vectors; PostgreSQL races
  8/32/100/200 clients in CI; RIVF adversarial 11/11 suites,
  88 checks, blind 80/80.
- Dual-Horizon corroboration: two distinct-origin sources must agree
  exactly, disagreement is UNKNOWN/UNVERIFIED, no single-source
  fallback, corroborates the indexer view not consensus, mock
  sources in tests, live dual-source run recorded operator-run
  (testnet SDF+Tatum, mainnet SDF+LOBSTR+Tatum; disagreement /
  unavailable fault injections fail closed, settling nothing).
- Durable signing authorization registry: unsigned authorization is
  in-process only; a file-backed signed authorization (pinned authorizer key,
  nonce + expiry) registered in the durable registry may be consumed
  exactly once cross-process on one host/shared filesystem, not
  multi-host; a serialized token alone never authorizes signing.
- Pilot kit: onboarding + structured feedback + operator-reported
  integration-time measurement. Pilot 0, no feedback or timing data
  yet. MPP/x402 adapters mapping-only (audit + fixture E2E
  simulation-only; no wire protocol, facilitator client, or peer
  interop claimed).
- Honest limits unchanged: pilot 0, independent reviewer 0, no
  security audit, traction 0/0, not production-ready, two-VM chaos
  16/16 but anti-affinity not guaranteed and not production HA.
- Video: held by Zul, not attached. This BUIDL is NOT submitted.
  Submit only after Zul preview + explicit confirmation. Deadline
  30 Dec 2026 03:00 WIB.

Signing scope (A/B/C): A. In-memory unsigned authorization is single-process only. B. File-backed file-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; this is not proof of production HA.
