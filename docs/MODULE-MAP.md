# Module Map — Stellar Praesidium (one map)

<!-- docs-consistency: v1
status: current
commit: 58ab20b
timestamp: 2026-12-26
reproduction: npm run demo:core && npm run judge:path
result: one-map architecture navigation at anchor 58ab20b; JS 611 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

One product, one workflow **VALIDATE → PROTECT → RECOVER → VERIFY**,
six core capabilities. This page is the only architecture map a new
reader needs; dated reports under `docs/` are evidence records, not
architecture (see [INDEX.md](INDEX.md) for navigation).

## Entry points (start here)

| Surface | Entry | Purpose |
|---|---|---|
| Judge | `judge.html`, `npm run judge:path` | 60-second reproduction |
| Operator | `npm run operator -- payouts.csv`, `docs/OPERATOR.md` | CSV batch → unsigned XDR → report |
| Live demo | `live.html`, `src/live-demo.mjs` | Freighter / disposable testnet E2E |
| Library | `src/index.mjs`, `types/aegis.d.ts` | SDK surface |
| CLI / MCP / REST | `bin/praesidium.mjs`, `bin/praesidium-mcp.mjs`, `src/rest.mjs` | decision/read only, never sign/submit |
| Verifier | `./verify.sh`, `independent-validation/` | Python-only offline verification |
| SDP smoke | `scripts/sdp-live-smoke.mjs` | read-only adapter check vs a real SDP tenant + Horizon |

## Six core capabilities → modules

1. **Payment Policy Engine** — `src/ecosystem.mjs` (`evaluatePolicy`),
   `src/validate.mjs`, GateCheck preflight (`src/aegis.mjs`,
   `src/flow.mjs`), Rust kernel (`rust/`, deterministic verdicts).
2. **Cross-System Idempotency** — `src/ecosystem.mjs`
   (`CrossSystemIdempotencyGuard`), `src/engines/guard.mjs`,
   stores in `src/stores/` (memory/file/SQLite/PostgreSQL).
3. **UNKNOWN Recovery** — `src/recovery-machine.mjs`,
   `src/persistent-recovery.mjs`, `src/engines/` (root-cause,
   planner, submission-state), `src/recovery-intelligence.mjs`
   (fencing; supporting, feeds recovery).
4. **Ledger Reconciliation** — `src/ecosystem.mjs`
   (`reconcileIndependent`), `src/ledger-settlement.mjs`,
   `src/dual-horizon.mjs`, `src/horizon.mjs`,
   `src/engines/reconciler.mjs`, `src/engines/settlement*.mjs`.
5. **Verifiable Receipt** — `src/evidence-receipt.mjs`,
   `src/verifier.mjs`, `src/independent-verifier.mjs`,
   `src/chain.mjs`, `src/hashchain-store.mjs`,
   `src/proof-network.mjs` (Merkle aggregation; supporting).
6. **Execution Authorization** — `src/signing-gate.mjs`,
   `src/shared-registry.mjs` (durable registry, one host),
   `src/operator-auth.mjs`, `src/operator-key-registry.mjs`.

## Supporting (strengthens core, not separate products)

Operator batch `src/operator.mjs` + `src/batch.mjs`; Sentinel
`src/sentinel.mjs` + `src/sentinel-outcomes.mjs` (anomaly HOLD,
never authorizes); assurance composition `src/assurance.mjs`;
observability/metrics `src/observability.mjs`,
`src/recovery-metrics.mjs`; demos `src/demo.mjs`,
`src/market-fit.mjs`, `src/simulator12.mjs`; benchmark
`src/benchmark.mjs`; fault injection `src/fault-injection.mjs`,
`src/distributed2.mjs`; claim/doc gates `src/claim-consistency.mjs`,
`scripts/docs-consistency.mjs`.

## Experimental / optional adapters (not product identity)

SDP adapter in `src/ecosystem.mjs` (deployment-tested 25 Dec 2026
against a real local SDP 7.2.0 testnet tenant — see
[SDP-LIVE-DEPLOYMENT-20261225.md](SDP-LIVE-DEPLOYMENT-20261225.md);
not a third-party tenant, not production); x402/MPP adapters in
`src/integrations.mjs` (mapping-only); Soroban evidence anchor
(`contracts/`, testnet); Freighter path in `live.html` (not
physical-wallet tested).

## Where do I change X?

- A validation rule → Rust kernel + `src/validate.mjs` + parity vectors.
- Duplicate semantics → `src/engines/guard.mjs` + store tests.
- Recovery decision → `src/recovery-machine.mjs` (never blind-retry UNKNOWN).
- Receipt format → `src/evidence-receipt.mjs` + `independent-validation/`
  verifier in the same change, or old evidence breaks.
- Public wording/metadata → canonical block in
  [PRODUCT-POSITIONING.md](PRODUCT-POSITIONING.md); copy verbatim.
- A claim about results → `CLAIMS.md` + `TEST-RESULTS.md` sync set;
  the docs gate rejects stale anchors/counts.

## Complexity rules

No new subsystem without mapping it to one of the six core
capabilities above. Supporting modules may not authorize, sign, or
submit. Historical reports are never edited into current claims;
supersede them and link from [INDEX.md](INDEX.md). Internal
`aegis-*` identifiers are protocol format names kept so historical
evidence stays verifiable; the public product name is always
**Stellar Praesidium**.
