# Customer Discovery — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 38e950c
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit transformation at anchor a07e01d; JS 492 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

Status: **no interviews conducted, no customers, pilot 0.** This kit tests the
hypothesis; it is not validation evidence.

## Hypotheses to falsify
1. Batch operators lose time/money to failed, duplicate, or UNKNOWN payouts.
2. Manual reconciliation is a recurring cost.
3. Ledger-backed proof has audit/support value worth integrating for.

## Recruiting
Marketplace payout operators using Stellar first (backend + ops leads);
payroll/remittance/batch-disbursement operators second.
Ask about the last payout incident before showing the product.

## Success criteria for continuing
Repeated, specific, costly incidents described unprompted; an operator agrees
to run the testnet pilot kit and publish the result. Polite interest is not
validation. Record refusals and disconfirming evidence too.

## Marketplace operator problem checklist (score only from their words)
- [ ] Duplicate seller payout happened or was feared on retry
- [ ] Seller could not receive (missing trustline / wrong issuer) found late
- [ ] Submission timeout left outcome UNKNOWN
- [ ] Manual reconciliation against Horizon/explorer each run
- [ ] Seller disputes need ledger proof to close
- [ ] Audit/finance asks for settlement evidence per batch
Unchecked boxes stay unchecked: no interview results exist yet.
