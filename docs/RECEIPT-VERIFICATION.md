# Receipt Verification — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 5725d22
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && node --test test/ecosystem.test.mjs && npm run compare:ecosystem
result: ecosystem-native assurance layer operator-run; SDP adapter tested against an operator-run local SDP 7.2.0 deployment (testnet payment SUCCESS ledger 6434451, smoke ledger-verified 1/1); not a third-party tenant, not production; pilot 0, independent reviewer 0
validation: operator-run
-->

`issueVerifiableReceipt` / `verifyVerifiableReceipt`
(`src/ecosystem.mjs`) produce a receipt containing payment identity,
external system/id, network, instructed destination/asset/amount,
reconciliation status, transaction hash, ledger, operation index,
and a SHA-256 integrity digest over the canonical receipt.

Verification is two separate questions:

1. **Integrity** — digest recomputation rejects tampered receipts.
2. **Settlement** — proven only when matching authoritative ledger
   evidence (successful, same hash, destination, asset, stroop-exact
   amount) is supplied. A valid signature or hash-chain alone never
   proves a payment occurred.

The standalone Python verifier in `independent-validation/` checks
receipt/bundle integrity without trusting the Praesidium application;
signed proof certificates and key rotation/revocation are in
`src/operator-auth.mjs` and `src/operator-key-registry.mjs`.
