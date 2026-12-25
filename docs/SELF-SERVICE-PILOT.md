# Self-service pilot recovery check — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 33304b6
timestamp: 2026-12-25T12:38:00Z
reproduction: npm run pilot:self-service -- --network testnet --csv docs/examples/self-service-pilot-sample.csv --out /tmp/self-service-pilot-report --force && node --test test/self-service-pilot.test.mjs
result: operator-run self-service recovery check shipped (hash/CSV in, JSON+Markdown report out); pilot 0, independent reviewer 0
validation: operator-run
-->

Bring your own transaction hash(es); get a recovery report. This is
the self-service on-ramp to a pilot — running it is **not** a pilot.
Pilot count stays **0** until a real operator runs Praesidium before
their own signer on a real payout and publishes the ledger hash. No
custody, no keys, nothing signed, nothing submitted: every lookup is
a read-only Horizon GET.

## Usage

```bash
# One hash, explicit network (required — no silent default):
npm run pilot:self-service -- --network testnet --hash <64-hex-tx-hash>

# One hash with the payout terms you expected:
npm run pilot:self-service -- --network public --hash <64-hex-tx-hash> \
  --expected-destination G... --expected-amount 25 --expected-asset XLM

# A CSV of hashes (sample: docs/examples/self-service-pilot-sample.csv):
npm run pilot:self-service -- --network testnet \
  --csv docs/examples/self-service-pilot-sample.csv \
  --out self-service-pilot-report
```

CSV columns: `hash` (required), `expected_destination`,
`expected_amount`, `expected_asset` (optional; asset is `XLM`,
`CODE`, or `CODE:ISSUER`). `--out` is a path prefix: both
`<out>.json` and `<out>.md` are written, and existing files are
refused without `--force`. Exit 0 means the report was generated
(UNKNOWN/HOLD entries are findings, not CLI failures); exit 2 is an
invalid-input refusal.

The sample CSV carries the operator-run SDP testnet transaction
`b39c8a7417170bceb92d8ca52a28583f35fba8d62af8f8d8af2bc249fece05c5`
(SUCCESS at ledger 6434451) with blank expected terms, so the sample
run confirms the transaction outcome only.

## Classification (fail-closed)

| Status | Meaning | Decision |
|---|---|---|
| `CONFIRMED` | Tx succeeded on the ledger and, when expected terms were supplied, a payment operation matches destination/amount/asset | `DO_NOT_REISSUE` |
| `FAILED` | Tx is on the ledger and failed; the payout did not settle | `DIAGNOSE_BEFORE_REISSUE` |
| `UNKNOWN` (`NOT_FOUND`) | Horizon 404: wrong network, not yet propagated, or never submitted — not proof of failure | `HOLD`, never blind-retry |
| `UNKNOWN` (timeout/error) | Horizon did not answer; no data substituted (`HORIZON_UNAVAILABLE_STALE`) | `HOLD` |
| `HOLD` (`EXPECTED_MISMATCH`) | Tx succeeded but no payment operation matches the expected destination/amount/asset | `HOLD` for human reconciliation |

Rules with no exceptions: `--network testnet|public` must be
explicit; invalid hashes and secret keys (`S...`) anywhere in the
input are refused before any fetch; duplicate hashes are refused;
`safeToRetry` is false in every outcome — reissue is a separate,
explicit decision after diagnosis, never automatic.

## Library use

```js
import { runSelfServicePilot, parsePilotCsv,
  formatSelfServicePilotMarkdown } from 'stellar-praesidium';

const report = await runSelfServicePilot({
  inputs: parsePilotCsv(csvText), network: 'testnet' });
console.log(report.summary); // { total, CONFIRMED, FAILED, UNKNOWN, HOLD }
```

Implementation: `src/self-service-pilot.mjs`,
`scripts/self-service-pilot.mjs`; unit tests with mock Horizon fetch
in `test/self-service-pilot.test.mjs` (confirmed, failed, 404,
mismatch, timeout, invalid hash, secret refusal, CSV parse,
explicit-network refusal). Mock-fetch tests are local evidence, not
a pilot and not independent validation.
