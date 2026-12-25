# Developer Quickstart — 10 Minutes

<!-- docs-consistency: v1
status: current
commit: 1c32d35
timestamp: 2026-12-25T09:07:43Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit transformation at anchor 1c32d35; JS 397 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

Prerequisite: Node ≥ 22.13. No keys, no account, nothing signed or submitted
in steps 1–3.

```bash
git clone https://github.com/mohamad824/stellar-praesidium.git
cd stellar-praesidium
npm ci
npm run demo:market-fit   # 500-payment dashboard (SIMULATED)
npm run judge:path        # 4-stage closed loop, offline, exit 0 on 4/4
./verify.sh               # independent Python verifier (stdlib only)
```

## Minimal Node integration
```js
import { parsePayoutCsv, classifyOperatorBatch } from 'stellar-praesidium';
const batch = classifyOperatorBatch(parsePayoutCsv(csvText));
console.log(batch.summary); // { SAFE, WARNING, BLOCKED, UNVERIFIED }
```
CSV columns: `destination,amount` required; `id,asset,issuer,memo,idempotency_key`
recommended. Non-native asset requires `issuer`. Rows without a stable
idempotency key are never signable.

## Operator journey (testnet evidence, unsigned handoff)
```bash
npm run operator -- payouts.csv --sender G... --out operator-out
npm run pilot             # self-service dry run; a dry run is not a pilot
```

## Error handling
BLOCKED/UNVERIFIED rows are excluded from unsigned XDR. UNKNOWN outcomes are
investigated by transaction hash and never blindly resubmitted. Horizon
failure degrades to `HORIZON_UNAVAILABLE_STALE`, never substituted data.

## Security requirements
Keep signing keys outside Praesidium; it never signs or submits. Pin issuer /
authorizer public keys out-of-band. Testnet only today; not production-ready.

## Troubleshooting
- `parsePayoutCsv: missing required column` — add `destination,amount` header.
- All rows UNVERIFIED — supply Horizon evidence or run the operator journey online.
- Judge path slow — use `npm run judge -- --offline`.
