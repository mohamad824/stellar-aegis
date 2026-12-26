# Production failure testing expansion + final judge demo (26 Dec 2026)

<!-- docs-consistency: v1
status: historical
historical-reason: dated report (26 Dec 2026); counts/anchor are that stage, superseded by PG-FAILURE-IDENTITY-STRICT-20261226.md (JS 530, anchor 1f65954)
commit: 0233a8f
timestamp: 2026-12-26
reproduction: npm run chaos:multihost && npm run demo:60-7 -- --testnet
result: multihost chaos 48/48 PASS (S9 gray blackhole, S10 thundering herd 1/20 winner, S11 same-node crash recovery lost=0/14 dup=0/14; one host label); demo 60-7 one flow PROBLEM to SETTLEMENT_PROOF, SIMULATION steps + TESTNET anchor read-back VERIFIED; JS 529 pass / 0 fail / 20 skipped
validation: operator-run
-->

Operator-run, 26 Dec 2026. Pilot 0, independent reviewer 0, not
production-ready — unchanged. Video held by Zul; no BUIDL submit;
nothing signed or submitted by this work.

## 1. Failure scenarios added (real gaps only)

Existing coverage before this change: one-host harness S0–S8
(streaming sync replication, replica lag, hard-sever app and
replication partitions, SIGKILL + manual promotion, split-brain
hazard + fencing, failover-back), netns isolation harness, and the
physical two-runner-VM workflow (partition cycles, SIGKILL,
promotion, fencing; chassis/AZ anti-affinity not guaranteed by
GitHub). Three production failure modes were not covered and are
now S9–S11 in `scripts/multihost-chaos.mjs`, run after S8 on the
surviving primary:

| # | Scenario | Measured result (26 Dec 2026, local) |
|---|---|---|
| S9 | Gray failure: blackhole partition app↔primary — TCP accepted and held, no RST, no bytes forwarded (`TcpProxy.blackhole()`); only the client timeout ends the attempt | Fail-closed, no ack after ~4.2 s client timeout, 0 rows created; after heal the same key reserves exactly once, duplicate blocked |
| S10 | Post-heal thundering herd: 20 app-host processes race the same idempotency key simultaneously | Exactly 1 winner, 19 blocked, 1 row |
| S11 | Same-node crash recovery: SIGKILL the surviving primary, restart the same data directory (WAL replay, no promotion, no standby) | Kill-to-queryable ~183 ms locally; lost acknowledged = 0/14 keys, duplicates allowed = 0/14 keys, new reserve works, final audit 15 rows / 15 keys |

Full local run: `MULTIHOST-CHAOS PASS: 48/48 checks`
(PostgreSQL 19.0 embedded binaries, two server processes + app
child processes on one host). The CI workflow
`.github/workflows/multihost-chaos.yml` now also greps the S9/S10
and crash-recovery lines so a silent scenario drop fails CI. The
physical two-VM workflow was dispatched via `gh workflow run` on
this change: run **51876357366** PASS (primary + standby +
verdict jobs, two separate GitHub runner VMs, PostgreSQL 16).
The one-host CI workflow run **51876363581** first FAILED 47/48:
S8's failback standby was `sync=async` because
`synchronous_standby_names='*'` had only ever been ALTER SYSTEM'd
on the original primary after the standby copy was taken, so the
promoted primary never inherited it and S8's "sync" reserve was
not synchronous. The harness now re-sets it on the promoted
primary once the failback standby streams and waits for
`sync_state=sync` before reserving; local re-run 48/48 with
`sync=sync`, and re-dispatched CI run **51877068480** PASS
(chaos + test wrapper, PostgreSQL 16).
The two-VM harness itself was not changed: its tunnel topology is
one-directional, so S9–S11 are one-host results and are not
claimed as two-VM evidence.

## 2. Production limits — still NOT proven (honest label)

- No automated failover: promotion is manual `pg_ctl promote` in
  every harness. No Patroni/etcd/consensus leader election, no
  STONITH/fencing agent, no production RTO number (the ~118–183 ms
  figures are local-process numbers).
- Split-brain safety still depends on operational fencing: the
  unfenced-old-primary hazard (S6) is demonstrated, not solved by
  the store alone. Epoch fencing is proven in the netns/physical
  harnesses; wiring it into a production deployment is operator
  work.
- No disk-full, WAL-archive failure, backup/restore or PITR test;
  no replication-slot invalidation under long partitions; no
  quorum or multi-standby synchronous priority; no clock-skew,
  WAN latency/loss, or connection-pool-exhaustion scenario.
- Async commits remain acked-but-at-risk (loss window =
  unreplicated WAL); only `synchronous_commit=remote_apply`
  reservations are covered by the lost=0 claims, and the price is
  write unavailability while the standby is down or lagging.
- Two GitHub runner VMs are two machines, not a production
  deployment: no guaranteed chassis/rack/AZ anti-affinity, no
  production traffic, no soak/load test during chaos beyond the
  S10 20-racer herd.

## 3. Final judge demo — one flow (`npm run demo:60-7`)

The seven steps now carry explicit phases forming one story, and
the CLI prints the problem first and a verdict last:

1. **PROBLEM** — a payout replayed, or submitted with an UNKNOWN
   outcome, double-pays the seller if retried blindly.
2. **PROTECTION** (steps 1–2) — valid payout GO + reserved once;
   duplicate replay BLOCKED.
3. **RECOVERY** (steps 3–4) — UNKNOWN held `WAIT_NO_RETRY`; blind
   re-reserve, UNKNOWN→DRAFT reissue, and in-flight external retry
   all REFUSED.
4. **SETTLEMENT_PROOF** (steps 5–7) — reservation-bound ledger
   evidence settles; wrong-amount evidence is rejected first
   (new negative check inside step 5: a bare successful hash
   proves nothing); sealed receipt VERIFIED; tampered receipt
   REJECTED.

Labels are explicit and machine-readable (`flow`, per-step
`phase` + `label`, `verdict` in `--json`): all seven steps are
**SIMULATION** over fixture evidence — nothing signed, submitted,
or settled. The optional `--testnet` read-back is **TESTNET** and
separate: it verifies the existing anchor transaction is
successful at its ledger and carries
`provesSettlementOfDemoPayment: false` — it proves commitment,
not correctness and not settlement of the demo payment. Network
failure reports UNVERIFIED, never PASS. Measured 26 Dec 2026:
`--testnet` run VERIFIED (anchor ledger 6427279), total ~1.1 s
against the 60 s budget.
