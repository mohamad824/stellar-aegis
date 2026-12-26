# SDP Real Integration Report — Stellar Praesidium

<!-- docs-consistency: v1
status: historical
historical-reason: dated report (26 Dec 2026); counts/anchor are that stage, superseded by PG-FAILURE-IDENTITY-STRICT-20261226.md (JS 530, anchor 1f65954)
commit: 7666097
timestamp: 2026-12-25T12:27:00Z
reproduction: node --test test/sdp-negative.test.mjs test/sdp-live-smoke.test.mjs test/ecosystem.test.mjs
result: SDP 7.2.0 operator-run testnet ledger 6434451 re-verified on Horizon 25 Dec 2026; 8/8 negative tests fail closed; JS 529 pass
validation: operator-run
-->

## Classification
| Evidence | Class |
|---|---|
| Adapter mapping/policy/idempotency tests | LOCAL |
| Negative tests with fixture SDP/Horizon HTTP servers | SIMULATED |
| SDP 7.2.0 deployment, 1 XLM payment SUCCESS, ledger 6434451 | TESTNET (operator-run local) |
| Third-party SDP tenant | EXTERNAL TENANT — **none yet** |
| Mainnet operation | PRODUCTION — **none** |

Full deployment record: [SDP-LIVE-DEPLOYMENT-20261225.md](SDP-LIVE-DEPLOYMENT-20261225.md);
machine evidence: [sdp-live-evidence-20261225.json](sdp-live-evidence-20261225.json).
Re-verified 25 Dec 2026 against Horizon testnet: tx
`b39c8a7417170bceb92d8ca52a28583f35fba8d62af8f8d8af2bc249fece05c5`
successful, ledger 6434451, operations endpoint readable.
Reproducing the full SDP deployment needs Docker/4GB per SDP docs
or the documented extracted-binary path; it was not re-run in this
pass, and no new transaction is claimed.

## Mapping audit (`src/ecosystem.mjs`)
Real SDP Payment JSON: `id`, `amount`, `status`,
`stellar_transaction_id`, `asset{code,issuer}`,
`receiver_wallet{stellar_address,stellar_memo}`, `sender_address`,
`external_payment_id`. Amount precision: decimal string, smoke
rejects >7 decimals or non-positive. Asset identity: `code:issuer`,
XLM as native. Recipient: StrKey shape enforced by smoke.
`classifySdpOutcome` never allows blind retry; SUCCESS without a
hash is UNVERIFIED; SUCCESS with a hash still requires ledger
verification (transaction successful + operation matching
destination/amount/asset).

## Negative tests (`test/sdp-negative.test.mjs`, 8/8 pass)
Invalid recipient, duplicate id, duplicate external id, delayed
confirmation (Horizon 404), missing hash, incorrect ledger amount,
8-decimal amount, conflicting status, network timeout
(`SDP_TIMEOUT_MS`), second identical instruction gets no
authorization. All fail closed: exit 1, `directIntegrationClaim:
false`, named problem. Bugs fixed in this pass: smoke previously
accepted any non-empty recipient/amount, duplicate payments, and
had no fetch timeout or operation-level amount check; adapter and
readiness-gate text still said SDP was untested after the 7.2.0
deployment — corrected without upgrading to external/production.

## Reproduce
```
SDP_BASE_URL=https://your-sdp.example SDP_API_TOKEN=<redacted> node scripts/sdp-live-smoke.mjs
```
Read-only. Without `SDP_BASE_URL`: exit 2 NOT RUN.
