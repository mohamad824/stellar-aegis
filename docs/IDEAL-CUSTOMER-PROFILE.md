# Ideal Customer Profile — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 38e950c
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit transformation at anchor a07e01d; JS 492 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

## Primary (hypothesis, unvalidated)
Marketplace payout operator using Stellar: a marketplace paying 100+
sellers per run in XLM/USDC, with an existing signer/wallet and
reconciliation pain. Secondary: payroll providers, remittance
platforms, and batch disbursement infrastructure.

Signals: recurring payout files (CSV/API), support tickets for missing
payments, manual ledger checking, audit/proof requirements, fear of double-pay
on retry. Technical buyer: backend/platform engineer; economic buyer:
operations/finance lead.

## Not the first customer
Single-payment consumer wallet users; teams wanting custody or signing done
for them; anyone needing mainnet production guarantees today (testnet only,
not production-ready, not audited).

## Validation status
No customer, interview, pilot, or willingness-to-pay evidence exists yet.
This profile is a testable hypothesis for docs/CUSTOMER-DISCOVERY.md.
