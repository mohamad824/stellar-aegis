# Demo script 3–5 min — Stellar Praesidium (video held by Zul; script only)

<!-- docs-consistency: v1
status: current
commit: 666511d
timestamp: 2026-12-25T01:40:23Z
reproduction: n/a — living reference document; currency checked by node scripts/docs-consistency.mjs
result: n/a — living reference document, no measured result claimed here
validation: operator-run
-->

**Secure Every Payment. Recover Every Failure.**

## 0:00–0:30 Problem / vulnerability / difference
"Sending a Stellar payment is easy; knowing it landed exactly once is
not. A payout fails on a missing trustline, or worse — it times out
after submission and nobody knows if the recipient was paid. Retry
blindly and you pay twice. GateCheck prevents, SettleBack recovers;
Praesidium closes the loop: Validate, Execute as unsigned handoff, Monitor,
Recover, Verify — one receipt chain, no custody, no keys, Praesidium never
signs or submits."

## 0:30–1:30 Simulator (dashboard, one click)
Open index.html → 12-scenario simulator. Point at missing-trustline
WILL_FAIL, look-alike RISKY, stale evidence UNVERIFIED (never GO),
uncertain UNKNOWN with reissue refused. "Deterministic, tested,
labelled simulation."

## 1:30–2:45 Real testnet + live demo + operator 100
Open live.html (Freighter testnet or one-click disposable): validate ->
reserve -> submit testnet -> ledger proof -> duplicate rejected ->
UNKNOWN investigated. Then operator-100 evidence: 100/100 settled
exactly once, 1 failed recovered, 1 UNKNOWN resolved, 1 duplicate
rejected (docs/OPERATOR-100-TESTNET-20261225.md).
Dashboard → testnet evidence. S1 GO payment proven from Horizon
(hash 01352c…), S2 issued-asset trustline+payment (39032f…), S3
WILL_FAIL predicted then real failed tx op_no_trust (b216a8…) into
recovery REPAIR_REQUIRED, S4 duplicate retry rejected with no second
tx, S5 lost-response UNKNOWN → ledger proof → SETTLEMENT_VERIFIED.
Click one explorer link live.

## 2:45–3:45 Independent verification
Portal verify.html → load testnet evidence → CHAIN VALID (browser
WebCrypto). Change one character → TAMPERED. CLI: node
bin/aegis-verify.mjs docs/TESTNET-EVIDENCE.json. "Don't trust us —
recompute."

## 3:45–4:30 Engineering proof
JS + Rust suites, parity vectors, PG 8/32/100 races + fork-proof
chain in CI, adversarial results doc. Benchmarks honest: SHA dominates.

## 4:30–5:00 Limitations + close
"Pilot zero, no independent reviewer or audit, traction 0/0, not
production-ready; two-VM chaos proven, not production HA. What exists is a
closed loop you can verify end-to-end today. Secure Every Payment.
Recover Every Failure."
