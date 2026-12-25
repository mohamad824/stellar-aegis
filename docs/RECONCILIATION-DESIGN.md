# Reconciliation Design — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 5725d22
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && node --test test/ecosystem.test.mjs && npm run compare:ecosystem
result: ecosystem-native assurance layer operator-run; SDP adapter mapping-and-local-engine, not tested against an actual SDP deployment; pilot 0, independent reviewer 0
validation: operator-run
-->

`reconcileIndependent(instructions, ledgerEvidence)` compares, per
instruction: expected destination, asset, and amount (stroop-exact)
against authoritative ledger evidence supplied by the caller.

Statuses: `SETTLED_VERIFIED`, `DUPLICATE_PAYOUT`,
`INCORRECT_DESTINATION`, `INCORRECT_ASSET`, `INCORRECT_AMOUNT`,
`FAILED_ON_LEDGER`, `UNRESOLVED_UNKNOWN`, `MISSING_EVIDENCE`.
Missing evidence is unresolved — never assumed settled or failed,
and an UNKNOWN outcome is investigated by hash, never blindly
resubmitted.

Retention strategy: Stellar RPC history is bounded (about 7 days by
default; check `getHealth` `oldestLedger`/`latestLedger`). Evidence
older than the RPC window must come from Horizon history (SDF-hosted
is bounded to about one year), Hubble, Galexie, or an operator
indexer. Praesidium records the evidence source and ledger reference
in the receipt so a reviewer can re-fetch from an archival source.
Dual-source corroboration (two independent ledger sources, exact
agreement required) is in `src/dual-horizon.mjs`.
