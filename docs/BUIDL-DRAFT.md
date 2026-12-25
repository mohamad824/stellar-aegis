# BUIDL draft — STELLAR PRAESIDIUM (NOT submitted)

<!-- docs-consistency: v1
status: current
commit: badabf6
timestamp: 2026-12-25T03:19:24Z
reproduction: npm run judge:path (judge path); currency checked by node scripts/docs-consistency.mjs
result: n/a — living reference document, no measured result claimed here
validation: operator-run
-->

Name: Stellar Praesidium
Tagline: Secure Every Payment. Recover Every Failure.
Positioning: Payment Assurance Infrastructure
Version: 0.2.0
Repo: https://github.com/mohamad824/stellar-praesidium
Demo: https://mohamad824.github.io/stellar-praesidium/
Judge path: `npm run judge:path` — 4 stages, one offline run (payment succeeds, duplicate rejected, UNKNOWN resolved without reissue, failure repaired); local simulation labelled, real testnet evidence referenced not contacted; exit 0 only on 4/4 PASS.
JS suite: 308 pass / 0 fail / 18 skipped (PostgreSQL suites run in CI)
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
gate, diagnosis/recovery decision, fee-bump pricing; Rust kernel 58/58, PostgreSQL suites JS 16/16 + Rust 15/15 in CI (verified settlement, concurrent races, resilience), JS suite: 308 pass / 0 fail / 18 skipped locally incl. staged recovery/receipt integrity/property/fault/replay, P3 wallet/Soroban/x402/PSP/MCP adapters, CI).
Distinct from the two submitted entries: Gatecheck prevents, SettleBack
recovers, Praesidium is the combined Payment Assurance Infrastructure.
Honest limits: pilot zero, no independent reviewer/validation/audit, traction 0/0,
production multi-host deployment not proven (PostgreSQL multi-client simulation only),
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
  traction 0/0, not production-ready, single-server PG simulation.
- Submit only after Zul preview + explicit confirmation. No video
  attached in this package.
