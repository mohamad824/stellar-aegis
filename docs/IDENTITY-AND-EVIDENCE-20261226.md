# Identity cleanup + honest evidence labels — 26 Dec 2026

<!-- docs-consistency: v1
status: current
commit: 769aa72
timestamp: 2026-12-26
reproduction: npm test && node scripts/docs-consistency.mjs
result: JS 611 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

One product: **Stellar Praesidium** — PROTECT → RECOVER → VERIFY.

## Aegis alias in package.json

`package.json` declares two bins: `praesidium` (`bin/praesidium.mjs`,
the active CLI) and `aegis` (`bin/aegis.mjs`). The `aegis` alias is a
deprecated compatibility shim kept only so historical commands and
evidence references keep working; it is not an active product identity.
Running any `bin/aegis*.mjs` shim now prints a deprecation warning to
stderr naming the `praesidium` replacement. Current documentation
(QUICKSTART, TECHNICAL-REFERENCE, and the other current docs) teaches
only the `praesidium` commands; historical dated reports keep their
original commands as records.

## CLAIMS identity

The old "GateCheck + SettleBack = Stellar Praesidium" headline is gone.
CLAIMS.md now opens with the one-product identity; GateCheck/SettleBack
survive only in a small provenance note as historical engine names.

## Feature inventory

docs/FEATURE-INVENTORY.md maps the six core capabilities simply onto
the three pillars (Protect: policy engine, idempotency, execution
authorization; Recover: UNKNOWN recovery, ledger reconciliation;
Verify: verifiable receipt). Everything else is labelled
supporting/internal machinery, not product identity.

## Production evidence — honest labels, unchanged

- Production deployment evidence: none. Not production-ready.
- Shared PostgreSQL across hosts and two-VM chaos evidence are not
  proof of production HA; no real multi-host orchestrator deployment
  exists.
- Independent security audit: 0. Independent reviewer: 0.
- Pilot operators: 0. Paying customers: 0. Willingness-to-pay:
  NOT_MEASURED. Market fit remains the weakest score (5.5/10 in
  docs/FINAL-9-5-READINESS-REPORT.md).

## Self-service evidence we can produce ourselves

`node scripts/market-evidence.mjs` re-run 26 Dec 2026 (operator-run):
external evidence all zero as above; self-produced evidence —
time-to-first-value demo completed in ~1.3 s (labelled OPERATOR-RUN
SIMULATION, measures our own demo friction, not adoption), pilot kit
complete (10/10 artifacts present). An external operator can evaluate
on testnet without custody via docs/PILOT-KIT.md; until one does, no
adoption is claimed.
