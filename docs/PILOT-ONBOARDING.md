# Pilot Onboarding — One Real Operator

<!-- docs-consistency: v1
status: current
commit: 38e950c
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit transformation at anchor 38e950c; JS 400 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

Status: **pilot 0.** A dry run is not a pilot.

1. Operator clones repo, runs `npm ci && npm run pilot` (dry run, no keys).
2. Operator prepares a testnet CSV (stable idempotency keys, issuer for USDC).
3. `npm run operator -- payouts.csv --sender G... --out operator-out` —
   review SAFE/WARNING/BLOCKED/UNVERIFIED; blocked rows never signable.
4. Operator signs unsigned XDR with their own signer (Praesidium never signs).
5. Reconcile by hash; UNKNOWN investigated, never blind-retried.
6. Export evidence bundle; operator publishes hash + feedback with consent.
7. Measure integration time (operator-reported) and exceptions found.

Safety: testnet first, disposable amounts, no private keys shared with anyone.
