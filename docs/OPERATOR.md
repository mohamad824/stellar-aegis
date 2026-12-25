# Operator journey — CSV to verified settlement

<!-- docs-consistency: v1
status: current
commit: 666511d
timestamp: 2026-12-25T08:20:00Z
reproduction: npm run operator -- payouts.csv --sender G... --out operator-out
result: operator CLI shipped at anchor a07e01d; JS 489 pass / 0 fail / 18 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

One command (read-only Horizon testnet evidence by default):

```bash
npm ci
npm run operator -- payouts.csv --sender G... --out operator-out
```

Offline (no account states — verdict stays `DRAFT_DO_NOT_SIGN`, fail-closed):

```bash
npm run operator -- payouts.csv --sender G... --offline --sequence 123 --out operator-out
```

## CSV format

Required columns: `destination,amount`. Optional: `id,asset,issuer,memo,idempotency_key,sender`.
Text memo ≤ 28 bytes. Non-native asset requires `issuer`. Every row should
carry a stable `idempotency_key` — rows without one are never signable.

## Risk classes — what to do

- `SAFE` — no deterministic rule fired on supplied evidence; not a guarantee.
- `WARNING` — operator review (large amount, unfunded destination). Duplicate
  intent and missing idempotency key are WARNING but **not signable**.
- `BLOCKED` — fix the row (invalid destination/sender/issuer, memo too long,
  duplicate request, missing trustline). Excluded from unsigned XDR.
- `UNVERIFIED` — evidence missing/stale. Excluded; rerun with fresh evidence.

## Output

`operator-out/operator-report.md` + `operator-report.json`: risk summary,
per-row findings (rule, reason, ledger, timestamp), reservations, final-gate
verdict, unsigned XDR per ≤100-payment chunk. Praesidium never signs or
submits — review the XDR, sign with your signer, submit, then reconcile by
tx hash. An uncertain outcome is UNKNOWN: investigate by hash, never blindly
reissue. Export the report JSON as batch evidence.

Pilot count today: 0. Self-service dry run: `npm run pilot`.
