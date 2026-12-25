# SettleBack external integration — assurance beside SDP / your backend

<!-- docs-consistency: v1
status: current
commit: 33304b6
timestamp: 2026-12-25T12:38:00Z
reproduction: node --test test/external-payment-adapter.test.mjs
result: generic external-record adapter shipped with local tests; TESTNET SDP operator-run ledger 6434451; external tenant none; pilot 0, independent reviewer 0
validation: operator-run
-->

Praesidium's SettleBack engine integrates with an external payment
system — Stellar Disbursement Platform (SDP) or any operator
backend — **without taking it over**. The external system keeps
disbursement creation, channel accounts, retry policy, signing and
submission. Praesidium adds the independent assurance layer around
each payment: policy, duplicate protection, UNKNOWN recovery,
reconciliation, and verifiable evidence. It holds no keys, never
signs, never submits, and takes no custody.

## Flow

```mermaid
flowchart LR
  EXT[External system<br/>SDP / operator backend] -->|payment record<br/>external_id, destination,<br/>amount, asset, status, tx_hash| ADAPTER[src/external-payment-adapter.mjs]
  ADAPTER -->|recovery input +<br/>reconcile input| PRAE[Praesidium assurance<br/>VALIDATE / PROTECT /<br/>RECOVER / VERIFY]
  PRAE -->|allow / hold / diagnose<br/>+ evidence receipt| EXT
  EXT --> SIGNER[SDP / operator signer<br/>owns disbursement + signing]
  SIGNER --> LEDGER[Stellar ledger]
  LEDGER -.->|read-only Horizon<br/>verification by hash| PRAE
```

In text: **External system → Praesidium assurance → SDP/operator
signer** (still the owner of disbursement and signing) → ledger →
read-only verification back into Praesidium. No arrow gives
Praesidium signing authority.

## Adapter contract

```js
import { mapExternalPaymentRecords } from 'stellar-praesidium';

const mapped = mapExternalPaymentRecords([
  { external_id: 'pay-1', destination: 'G...', amount: '25',
    asset: 'XLM', status: 'success', tx_hash: '<64 hex>' },
]);
// mapped[0].recoveryInput  — investigate by hash + expected terms,
//                            idempotencyKey = external_id
// mapped[0].reconcileInput — expected vs on-chain, by external_id
// mapped[0].classification — fail-closed state + decision (below)
```

Record fields: `external_id` (required; it is the idempotency
identity), `destination` (G.../C...), `amount` (positive decimal,
≤7 places), `asset` (`XLM`, `CODE`, or `CODE:ISSUER`), `status`,
`tx_hash` (optional, 64 hex when present). Duplicate `external_id`
values in one batch are refused; secret keys anywhere are refused.

Fail-closed status classification:

| External status | Praesidium state | Decision |
|---|---|---|
| success-like **with** `tx_hash` | `CONFIRMED` (claimed) | verify the hash on the ledger before marking paid |
| success-like **without** `tx_hash` | `UNKNOWN` | `HOLD` — an external "paid" flag proves nothing |
| explicit failure (`failed`, `rejected`, `canceled`, `returned`, …) | `FAILED` | diagnose before any reissue |
| anything else (`pending`, `submitted`, `processing`, empty, vendor strings) | `UNKNOWN` | `HOLD`, never blind-retry |

Ambiguity never becomes `FAILED` (that would invite a duplicate
reissue) and never becomes `CONFIRMED`. `safeToRetry` is false in
every classification. For SDP's native payment JSON, the SDP-shaped
adapter (`createSdpAdapter` in `src/ecosystem.mjs`,
[SDP-INTEGRATION.md](SDP-INTEGRATION.md)) maps the real SDP fields;
this generic adapter is for non-SDP backends and exports.

## Evidence classification (honest labels)

| Label | What exists | What it does not prove |
|---|---|---|
| `LOCAL` adapter test | `test/external-payment-adapter.test.mjs` unit tests of the mapping + classification above, run operator-side | any live integration |
| `TESTNET` SDP operator-run | SDP 7.2.0 run operator-local on testnet 25 Dec 2026: real disbursement paid, SUCCESS at ledger 6434451, smoke mapped 1/1 with Horizon verification ([SDP-LIVE-DEPLOYMENT-20261225.md](SDP-LIVE-DEPLOYMENT-20261225.md)) | a third-party tenant, production use |
| `EXTERNAL TENANT` | **none yet** — no external operator/SDP tenant runs Praesidium | — |

Pilot 0, independent reviewer 0, not production-ready. The first
external tenant that publishes a real payout gated by Praesidium
before its own signer changes the pilot count; until then these
labels stay exactly as written.
