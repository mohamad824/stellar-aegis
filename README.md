# STELLAR AEGIS

**Payment Assurance Infrastructure**

**Secure Every Payment. Recover Every Failure.**

GateCheck + SettleBack = Stellar Aegis

- **Aegis Validate** — GateCheck engine. Preflight recipient check, verdict
  GO / RISKY / WILL FAIL with reasons (GO is not a guarantee), unsigned
  repair plan per signer.
- **Aegis Execute** — payment execution as unsigned handoff: anti-duplicate
  reservation (Duplicate Guard, idempotency-key bound) and the final gate
  `verifyBeforeSigning` (sequence freshness + reservation binding; failure =
  DRAFT — DO NOT SIGN, reservations released). Aegis never signs and never
  submits: execution is the operator's human signer outside Aegis.
  No custody, no keys.
- **Aegis Recover** — SettleBack engine. Monitor outcome, diagnose root
  cause per operation, recovery plan as unsigned XDR per signer, reconcile
  expected vs on-chain one-to-one.
- **Aegis Verify** — cryptographic evidence. Receipt binding verdict, gate,
  recovery and reconciliation; every claim mapped to reproducible evidence
  in CLAIMS.md.

One closed loop, one receipt. Aegis sits beside SDP, wallets and x402
facilitators; it does not replace them.

Demo60: https://mohamad824.github.io/stellar-aegis/ · Evidence: https://mohamad824.github.io/stellar-aegis/evidence.html

## Rust decision kernel (main engine)

Rust is the main engine of Aegis (`rust/`, crate `aegis-kernel`): verdict
aggregation, anti-duplicate reservation, final gate, diagnosis
classification, staged recovery repair verification, Aegis Verify
receipts and fee-bump replace-by-fee pricing. The Rust core has zero
mandatory external dependencies, while PostgreSQL is an optional
feature (`postgres`) with additional dependencies. The JavaScript layer is the Horizon/XDR transport
(live reads, unsigned XDR via the official Stellar JS SDK) and must not
re-decide what the kernel decides.

```
cargo test --manifest-path rust/Cargo.toml
cargo run --manifest-path rust/Cargo.toml -- demo
npm install
npm test
node bin/aegis.mjs check <destination> <amount> [CODE:ISSUER]
node bin/aegis.mjs recover <txHash>
node bin/aegis-mcp.mjs   # MCP stdio server (decision/read tools only)
```

## Roadmap P0–P3 (24 Dec 2026)

- **P0 security:** final gate fails closed on missing sequence metadata;
  reissue explicit allowlist (unknown = manual review); regression tests
  in Rust + JS.
- **P1 payment safety:** PostgreSQL transactional reservation
  (UNIQUE(sender, idempotency_key)), 8- and 20-client concurrent races
  exactly one winner, different-key/missing-key/expiration/rollback/
  connection-interruption/partition fail-closed tests in CI against real
  PostgreSQL, and verified settlement (`mark_settled_verified`: atomic
  row-locked transition only on ledger evidence matching the
  reservation exactly; the bare-hash helper is explicitly
  test-only). Staged recovery: plan and repair submission prove
  nothing — reissue eligibility requires fresh trustline/balance/
  authorization evidence re-read from the ledger. Simulation on one
  server — not production multi-server deployment.
- **P2 verification:** deterministic property-based tests (1,000 cases,
  reproducible seed), adversarial gate/recovery/settlement/receipt
  tests, fault injection (Horizon missing/timeout), replay/idempotency
  tests, 100-payment recovery simulation, receipt SHA-256 integrity
  with cross-language Rust/JS digest vector. CI also runs rustfmt,
  clippy (-D warnings) and rustdoc. Independent reviewer package:
  docs/VALIDATION.md — **no independent reviewer yet**.
- **P3 ecosystem:** adapters in `src/integrations.mjs` — Stellar wallets
  (Freighter-style sign handoff), Soroban invocation descriptor, x402
  facilitator mapping, PSP batch/webhook mapping, MCP server
  (`bin/aegis-mcp.mjs`). All unsigned handoffs; Aegis never signs/submits.

## Relation to the two submitted entries

Gatecheck (BUIDL 55075) prevents; SettleBack (BUIDL 56196) recovers.
GateCheck + SettleBack = Stellar Aegis, the combined Payment Assurance
Infrastructure above both.

## Honest limits

No customer pilot. No independent reviewer, validation, or security audit. Traction 0.
Final gate fails closed on missing sequence metadata (UNVERIFIED);
reissue is an explicit allowlist (unknown classes = manual review);
settlement is proven from the ledger, not by a bare hash alone;
the Rust Duplicate Guard has a PostgreSQL transactional store
(feature `postgres`) integration-tested in CI — multi-client
simulation on one server, not production multi-server deployment.
Aegis Execute is unsigned handoff only — Aegis does not execute payments
itself. See CLAIMS.md.
