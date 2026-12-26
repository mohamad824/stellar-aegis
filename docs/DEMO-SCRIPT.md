# Demo script 3–5 min — Stellar Praesidium (video held by Zul; script only, NOT submitted)

<!-- docs-consistency: v1
status: current
commit: 269fdfd
timestamp: 2026-12-25T20:36:00Z
reproduction: npm run judge:path && npm test (script segments labelled simulation / fault injection / real testnet below)
result: 3-5 minute demo script, VALIDATE PROTECT RECOVER VERIFY, segments labelled simulation/fault injection/real testnet; pilot 0, no independent reviewer; video held, BUIDL not submitted
validation: operator-run
-->

**Secure Every Payment. Recover Every Failure.**

Positioning, say it once: "Stellar Praesidium protects marketplace payouts against duplicate payments, uncertain settlement outcomes, and unsafe recovery."
Canonical workflow, say it once and use it throughout:
VALIDATE (check before execution) → PROTECT (prevent duplicate and
unauthorized execution; unsigned handoff to the operator's signer) →
RECOVER (resolve uncertain/failed safely) → VERIFY (prove outcomes
with verifiable evidence). Praesidium never signs, never submits, holds no keys.
Label every segment out loud: **simulation**, **fault injection**, or
**real testnet** — never let a simulated segment sound settled.

## 0:00–0:30 Problem / vulnerability / difference
"Sending a Stellar payment is easy; knowing it landed exactly once is
not. A payout fails on a missing trustline, or worse — it times out
after submission and nobody knows if the recipient was paid. Retry
blindly and you pay twice. GateCheck prevents, SettleBack recovers;
Praesidium closes the loop: Validate, Protect, Recover, Verify — one receipt chain, no
custody, no keys, Praesidium never signs or submits."

## 0:30–1:30 Simulator (dashboard, one click) — SIMULATION
Open index.html → 12-scenario simulator. Point at missing-trustline
WILL_FAIL, look-alike RISKY, stale evidence UNVERIFIED (never GO),
uncertain UNKNOWN with reissue refused. Say explicitly:
"Deterministic, tested, labelled simulation — nothing here touched a
network or settled."

## 1:30–2:45 Real testnet + live demo + operator 100 — REAL TESTNET
Open live.html (Freighter testnet or one-click disposable): validate ->
authorize -> reserve -> submit testnet (operator's signer, not
Praesidium) -> ledger proof -> duplicate rejected -> UNKNOWN
investigated. Then operator-100 evidence: 100/100 settled exactly
once, 1 failed recovered, 1 UNKNOWN resolved, 1 duplicate rejected
(docs/OPERATOR-100-TESTNET-20261225.md). Dashboard → testnet evidence.
S1 GO payment proven from Horizon (hash 01352c…), S2 issued-asset
trustline+payment (39032f…), S3 WILL_FAIL predicted then real failed
tx op_no_trust (b216a8…) into recovery REPAIR_REQUIRED, S4 duplicate
retry rejected with no second tx, S5 lost-response UNKNOWN → ledger
proof → SETTLEMENT_VERIFIED. Click one explorer link live. Say:
"Testnet only, real hashes, no mainnet funds."

Fault-injection insert (label it): dual-Horizon disagreement /
unavailable injections fail closed UNKNOWN/UNVERIFIED and settle
nothing; that is fault injection against real endpoints, not a
settlement (docs/DUAL-HORIZON-LIVE-20261225.md).

## 2:45–3:45 Independent verification — OFFLINE RECOMPUTATION
Portal verify.html → load testnet evidence → CHAIN VALID (browser
WebCrypto). Change one character → TAMPERED. CLI: node
bin/praesidium-verify.mjs docs/TESTNET-EVIDENCE.json. "Don't trust us —
recompute." Note: no independent reviewer has published a
reproduction yet; this is the package for one, not the result.

## 3:45–4:30 Engineering proof — OPERATOR-RUN NUMBERS
JS suite: 597 pass / 0 fail / 31 skipped; Rust 62 pass / 0 fail;
Rust↔JS parity 10,000 vectors; PostgreSQL races 8/32/100/200 clients
exactly-one-winner in CI (one server, plus one operator-run two-VM
chaos PASS 16/16, anti-affinity not guaranteed); RIVF adversarial
11/11 suites, 88 checks; durable signing authorization registry
(unsigned authorization in-process only; signed + registered,
pinned authorizer key, consumable exactly once cross-process on one
host/shared filesystem, not multi-host; serialized token alone never
authorizes signing); MPP/x402 mapping-only audit (fixture E2E is
simulation-only, no facilitator/peer interop). Benchmarks honest:
SHA dominates; synthetic fixtures, not an SLO.

## 4:30–5:00 Limitations + close
"Pilot 0, no independent reviewer or audit, traction 0/0, not
production-ready; two-VM chaos proven, not production HA; video held
by Zul and BUIDL not submitted at recording time. What exists is a
closed loop you can verify end-to-end today. Secure Every Payment.
Recover Every Failure."

Signing scope (A/B/C): A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; this is not proof of production HA.
