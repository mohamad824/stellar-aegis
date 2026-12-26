# Independent Reproducibility + Operator Pilot — 26 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: 8e91698
timestamp: 2026-12-26T07:44:00+07:00
reproduction: git clone https://github.com/mohamad824/stellar-praesidium && cd stellar-praesidium && RIVF_SEED=cleanroom-20261226-zul ./verify.sh && npm ci && npm run judge:path && npm run pilot:sim && npm run demo:60-7
result: clean-room PASS blind 80/80 fresh seed, judge:path 4/4, operator simulation 512 rows 12 duplicates prevented reconcile measured; JS 513 pass / 0 fail / 18 skipped; pilot 0, independent reviewer 0, no operator replies
validation: operator-run
historical-reason: dated 26 Dec 2026 clean-room snapshot at commit 8e91698 (JS 512-era anchor a538a07); its JS 513 header claim was drift found by the 26 Dec evidence-sync audit; superseded by docs/EVIDENCE-SYNC-REPRODUCIBILITY-20261226.md (fresh-seed author-run at anchor 23874ae, raw JSON recorded)
-->

Primary message: Praesidium protects Stellar marketplace payouts against
duplicate execution, uncertain outcomes, and unverifiable settlement.
It complements Stellar and SDP; it does not replace Stellar
infrastructure, wallets, signers, Horizon/RPC, or SDP.
Pilot count 0. Independent reviewer count 0. Not production-ready.

## 1. Clean-room reproduction (operator-run, externally reproducible)

From a fresh clone of commit `8e91698` into an empty directory,
`npm ci` (5.7 s), then:

- `RIVF_SEED=cleanroom-20261226-zul ./verify.sh` — **RESULT: PASS**
  in 12.0 s, python3 standard library only, no install/network/secret.
  Blind adversarial cases generated from the fresh seed:
  **80/80 PASS**. Adversarial suites **11/11**, evidence bundle,
  signed certificate, and recovery/failover evidence VERIFIED.
  PASS means the attack was rejected or the evidence held; FAIL
  would mean an attack was accepted. Any outsider can pick their own
  seed and rerun; that rerun — not this report — is the check.
- `npm run judge:path` — **4/4 PASS** in 0.04 s (valid payment,
  duplicate rejected, UNKNOWN investigated without reissue, failure
  repaired), labelled LOCAL SIMULATION with real testnet
  counterparts referenced, not contacted.

This is author-run reproducibility evidence. It is **not**
independent validation: no external reviewer has published a rerun.

## 2. Operator pilot simulation (SIMULATION, measured)

`npm run pilot:sim` — marketplace payout batch imported from CSV:
512 rows (500 sellers × 10 USDC + 12 exact duplicate resubmissions,
5 recipients without trustline evidence of trustline).

Measured on this machine (single run, simulated outcomes):

| Stage | Result | Time |
|---|---|---|
| CSV import | 512 rows | ~5 ms |
| Classify | SAFE 495, BLOCKED 17 | ~14 ms |
| Reserve | 495 reserved, **12 duplicates prevented** | ~28 ms |
| Reconcile | 490 SETTLED_VERIFIED, 2 FAILED_ON_LEDGER, 3 MISSING_EVIDENCE (UNKNOWN, held, never blind-retried) | ~2 ms |

Total ~51 ms. Real testnet counterpart: `npm run operator:100`
(100/100 settled exactly once, operator-run testnet).

## 3. Real operator feedback: none received

Outreach checked 26 Dec 2026 07:44 WIB: **no replies** from Flyn,
Payd, Fiatsend, or Beans. The Flyn message is still undelivered
(Gmail temporary-delay notice, retrying 67 hours). Payd, Fiatsend,
and Beans messages were accepted by Gmail; acceptance is not proof
of delivery or reading. No feedback is recorded because none
exists. Pilot operator count: **0**. Nothing here claims a partner,
customer validation, or willingness to pay.

## 4. Production reliability boundaries (honest labels)

- `npm run chaos:multihost` rerun 26 Dec 2026: **38/38 PASS**
  (one-host label): partition, SIGKILL primary, promote, fencing
  epoch bump with stale writer fail-closed, failback, duplicate=0,
  lost acknowledged=0/11. First attempt failed on local disk space
  in /tmp, not on an invariant; rerun after cleanup passed.
- Two-VM GitHub Actions evidence (16/16, separate runners) stands
  from 26 Dec 2026; anti-affinity chassis/AZ is not guaranteed.
- **Not proven:** production multi-host deployment, production DB
  failover under real load, split-brain across real network
  partitions between physical hosts. Replay protection and fencing
  are proven in the tested topologies only.

## 5. Stellar-native integration boundaries

- SDP: operator-run local deployment of SDP 7.2.0 on testnet,
  payment SUCCESS ledger 6434451, Praesidium smoke ledger-verified
  1/1. `npm run sdp:smoke` without `SDP_BASE_URL` reports NOT RUN
  and claims no direct integration. Not a third-party tenant, not
  production.
- XDR binding, Horizon verification, and Soroban testnet anchoring
  are exercised by the existing suites; anchor proves a digest
  existed at a ledger, not that a verdict was correct.
- Praesidium complements SDP/SDK/Horizon/RPC/wallets; it holds no
  keys, signs nothing, submits nothing itself.

## 6. Judge demo (60 seconds)

`npm run demo:60-7` — 7 labelled SIMULATION steps in 9 ms: valid
payment GO, duplicate BLOCKED, UNKNOWN held, blind retry REFUSED,
ledger evidence SETTLED (fixture), receipt VERIFIED, tampered
receipt REJECTED. Real testnet read-back: `--testnet` flag.
