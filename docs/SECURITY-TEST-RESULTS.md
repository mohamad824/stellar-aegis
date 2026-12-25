# Security test results — Stellar Praesidium (24 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 2480274
timestamp: 2026-12-24
reproduction: tests named in body; run npm test at stated date
result: confirmed defects and fixes table in body; operator-run, not an audit
validation: operator-run
historical-reason: dated report (2026-12-24); kept as evidence, superseded by later reports where applicable
-->

Operator-run, not an independent audit. Pilot 0, no independent reviewer.

## Confirmed & fixed in this upgrade
| Defect | Evidence | Fix |
|---|---|---|
| Issuer-as-sender falsely flagged SENDER_NO_TRUSTLINE | testnet S3 first run reasonCodes | assurance skips trustline/balance check when sender==issuer; S3 rerun codes=[DESTINATION_NO_TRUSTLINE] |
| Failed-tx hash printed as byte list (invalid explorer link) | testnet S3 first run | Buffer.from(tx.hash()).toString('hex'); rerun hash b216a8… verified failed on Horizon |
| Verifier rejected nested chain export (TESTNET-EVIDENCE.json) | aegis-verify exit 1 | unwrap nested chain; exit 0, head c1176a… |
| RecoveryMachine resume crashed (private-method brand check) | top5 test failure | _audit/_persist; restart test passes |
| Reservation plan shape in demo reserved 0 payouts silently | S1 reservationId null | correct steps/payments shape; duplicate S4 rejected |

## Attack coverage (all passing; see test files)
- XDR tamper/substitution, forged/serialized gate verdict, duplicate
  signing, network/account/sequence/reservation mismatch
  (test/signing-and-recovery-states.test.mjs, pre-existing).
- Assurance: secret-seed destination/sender, amount 0/negative/8dp/
  exponent/huge, memo overflow, fee below base, self-payment,
  look-alike asset, stale evidence → UNVERIFIED, 500-case garbage fuzz
  never GO (test/top5-adversarial.test.mjs).
- Chain: tamper, reorder, truncate, replay, expiry, backwards time,
  forged hash (test/top5-assurance.test.mjs).
- Settlement P0-A: forged hash, wrong amount/memo, ambiguous duplicate
  ops, failed tx, malformed hash, Horizon unreachable → never settled.
- Recovery P0-B: restart in-flight → UNKNOWN, reissue refused, confirm
  without ledger proof refused, state skipping refused, reissue once.
- Chain stores P0-C: SQLite 8 connections × 40 appends no fork;
  PostgreSQL advisory lock + UNIQUE(prev_hash), 32-writer CI test.
- PG races 8/32/100, multi-process, crash, settlement/release/expiry
  (CI, pre-existing + chain marker).
- Rust property sweep 1,000 + parity vectors; JS/Rust digest vector.

## Residual risks (honest)
- Signing authorization is in-process only; a compromised operator host
  is out of scope. DB credential holders can write tables directly
  (chain detects tamper only against a published head).
- Horizon is trusted for ledger evidence; a lying Horizon mirror could
  mislead settlement (mitigate: compare independent Horizon/explorer).
- Polling monitor is not real-time; UNKNOWN resolution depends on
  Horizon availability.
- Single-server PG simulation; no multi-host partition/failover/
  replication proof. Async replication can lose committed reservations.
- Look-alike detection needs a caller registry; heuristics are not proof.
- No independent audit/reviewer, pilot 0, not production-ready.

## Untested
- Mainnet funds flow (by design: no custody/sign/submit in product).
- Freighter live extension (adapter interface tested with fake signer).
- Soroban contract anchoring (decision doc: not deployed).
- Load beyond 100 PG clients; clock-skew across hosts.
