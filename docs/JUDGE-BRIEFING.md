# Judge briefing — Stellar Praesidium (one page)

<!-- docs-consistency: v1
status: current
commit: d8b4a51
timestamp: 2026-12-25T20:40:00Z
reproduction: npm run judge:path (plus paths in body)
result: synchronized to anchor d8b4a51; JS 602 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

**Secure Every Payment. Recover Every Failure.** Payment assurance
beside the signer: validate before signing, reserve exactly-once, hand
off unsigned XDR only, recover uncertain outcomes from ledger proof —
never blind-retry — and seal verifiable evidence. **Praesidium never holds
keys, never signs, never submits, never custodies.**

Version 0.2.0 · Repo: https://github.com/mohamad824/stellar-praesidium ·
Demo: https://mohamad824.github.io/stellar-praesidium/
JS suite: 602 pass / 0 fail / 31 skipped (PostgreSQL suites run in CI).
Rust 62 pass / 0 fail; Rust↔JS parity 10,000 vectors; PostgreSQL races
8/32/100/200 clients in CI (PostgreSQL multi-process races, separate
from the in-process concurrency ladder 1/8/32/100/200). Anchor
`d8b4a51`. Canonical workflow:
VALIDATE → PROTECT → RECOVER → VERIFY
(authorize/execute-handoff/monitor-reconcile are stages inside
PROTECT/RECOVER, not a second headline). Pilot kit now carries structured feedback +
operator-reported integration-time measurement (pilot 0, no data yet);
x402 has a live testnet facilitator settle (ledger 6443840); MPP
remains mapping-only (audit + fixture E2E, simulation-only; no
facilitator/peer interop claimed).

## Run this first (< 3 minutes)

```sh
./verify.sh                         # independent verification, python3 only, no secret/config
npm ci
npm run judge:path                  # 4 stages, one offline run; 4/4 PASS = exit 0
node demo/judge-demo.mjs            # 9 scenarios; live anchor read-back
node demo/judge-demo.mjs --offline  # same, anchor labelled UNVERIFIED
scripts/verify-testnet-anchor.sh    # anchor only, read-only, exit 0/1/2
npm test                            # full suite
npm run bench                       # critical-path p50/p95/p99 (operator-run)
```

`npm run judge:path` (`scripts/judge-path.mjs`) tells the whole
story in one offline, deterministic run — (1) payment succeeds,
(2) duplicate rejected, (3) UNKNOWN investigated/resolved by ledger
proof with zero reissues, (4) missing-trustline failure repaired
(unsigned repair plan → staged verification → reissue). Its
evidence is labelled **local simulation**; real testnet
counterparts S1/S4+S10/S6+S7/S3 below are referenced, not contacted.

Browser first look: the demo page opens with a 60-second
Validate → Execute (duplicate rejected) → Recover UNKNOWN → Verify
flow computed live by the production engine, then P0/P1 cards and
the measured critical-path benchmark table (docs/BENCHMARKS.md,
operator-run synthetic fixtures — not capacity, not an SLO).

Expected: scenarios 1–8 PASS offline in well under a second of engine
time; scenario 9 PASS when testnet RPC/Horizon are reachable, otherwise
honestly **UNVERIFIED** (never a fabricated pass). Exit 1 on any FAIL.

## The 9 scenarios (production engines in `src/`, no Praesidium mocks)

| # | Scenario | What it proves | Evidence label |
|---|---|---|---|
| 1 | **GO** | Valid payment validated, sentinel-clean, reserved once; GO ≠ guarantee | Simulated account evidence; unsigned, not settled |
| 2 | **WILL FAIL trustline** | Destination without trustline caught pre-signing (`DESTINATION_NO_TRUSTLINE`) + repair named | Simulated; real testnet twin: evidence S3 |
| 3 | **Duplicate blocked** | Exact replay blocked on guard/validate/sentinel; 120 concurrent attempts (20 mutated) → 1 winner | Single-process store; PG race is CI-proven |
| 4 | **XDR modified** | Envelope swapped after validation (attacker + 100× amount) → final gate **DO NOT SIGN**, no authorization; untouched XDR passes | Unsigned handoff; Praesidium never signs |
| 5 | **UNKNOWN** | Uncertain outcome held `WAIT_NO_RETRY`; expired-unknown not reclaimable; 0 reissue-eligible | Offline decision logic |
| 6 | **Recovery ledger** | UNKNOWN cannot reissue or self-confirm; forged ledger evidence rejected; only reservation-bound ledger proof → `SETTLEMENT_VERIFIED` | Simulated Horizon evidence; real twin: S6/S7 |
| 7 | **Receipt** | Sealed receipt + evidence bundle verify; status `UNKNOWN/not_proven` claims no settlement | Binds the decision, not a payment |
| 8 | **Tamper rejected** | Forged receipt/bundle/proof/certificate INVALID; proof replay = REPLAY | Offline cryptography |
| 9 | **Testnet anchor** | Existing Soroban anchor read back live: RPC `get/count/has/submitter` + Horizon tx | **Real testnet**, read-only; see below |

Real testnet counterparts (10 scenarios, hash-chained, anchored):
[`TESTNET-EVIDENCE-10.json`](TESTNET-EVIDENCE-10.json) — verify with
`node bin/praesidium.mjs verify docs/TESTNET-EVIDENCE-10.json`.

## Testnet anchor (real, already deployed — verify, don't redeploy)

- Contract `CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB`
  — https://stellar.expert/explorer/testnet/contract/CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB
- Anchor tx `721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44`,
  ledger 6427279 — https://stellar.expert/explorer/testnet/tx/721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44
- Anchored hash = evidence chain head
  `39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467`;
  duplicate anchor rejected (`AlreadyAnchored`, simulation-checked).
- Deployment / invocation / verification, separated:
  [`TESTNET-DEPLOYMENT.md`](TESTNET-DEPLOYMENT.md). Deploying again
  (`scripts/deploy-testnet.sh --execute`) creates a *different*
  contract; judges only need the read-only verify script.

## Honest limits (read before scoring)

- **Pilot 0, independent reviewer 0, security audit 0, traction 0.**
  This proves controls compose and fail closed; it does not prove
  market adoption. Production high availability does not exist yet:
  an automated failover controller (fencing epoch, quorum,
  split-brain protection) is tested in-process plus a durable
  PostgreSQL fencing authority in CI, but no real multi-host
  orchestrator deployment exists and the two-VM chaos evidence
  is not HA. Simulated disk-full
  ENOSPC is simulation, not physical disk validation. The
  judge-ready benchmark is in-process, not PostgreSQL production;
  the PostgreSQL reserve benchmark p50/p95/p99 runs in CI
  (`JS PG BENCHMARK` log line), CI numbers, not a production SLO.
- **Testnet only.** No mainnet deployment, no live funds moved in the
  judge demo, anchor instance frozen at one anchor (ephemeral deployer
  discarded). An anchor proves commitment, not evidence correctness.
- **Not production-ready, not audited.** Single authorized anchor
  submitter. PostgreSQL evidence: CI races on one server plus one
  operator-run physical two-VM chaos PASS (run 51739053477,
  verdict 16/16, duplicate=0, lostAcked=0/18,
  lostSyncAcked=0/10; chassis/AZ anti-affinity not
  guaranteed), not a production multi-server deployment.
- **Security boundary.** Unsigned authorization is in-process only;
  a file-backed signed authorization registered in the durable signing
  authorization registry (pinned authorizer key, nonce + expiry) may
  be consumed exactly once cross-process on one host/shared
  filesystem, not multi-host; a serialized token alone never
  authorizes signing; the
  duplicate-signing burn is shared cross-process on one
  host/shared filesystem via the locked file registry when
  supplied, not multi-host; the PostgreSQL-backed signed authorization and PostgreSQL burn registry are shared across hosts using the same PostgreSQL database (form C), which is not proof of production HA. Dual-Horizon: two distinct-origin

  sources must agree exactly, disagreement is UNKNOWN/UNVERIFIED,
  no single-source fallback, corroborates the indexer view not
  consensus, mock sources in tests, live dual-source run recorded
  operator-run (docs/DUAL-HORIZON-LIVE-20261225.md). Operator key rotation/revocation registry shipped
  (append-only hash-chained, pinned registry admin key, proof of
  possession; operator-run ceremony drill with ephemeral keys run 25 Dec 2026 (19/19, testnet-anchored, docs/KEY-ROTATION-CEREMONY-20261225.md), not a production ceremony).

**Signing authorization forms (A/B/C, verified against
`src/signing-gate.mjs` + `src/shared-registry.mjs` +
`src/stores/postgres-registries.mjs`):** A. In-memory unsigned
authorization — object identity, in-process only, never serialized.
B. File-backed durable authorization — signed (pinned authorizer
key, nonce + expiry), registered in the durable signing
authorization registry, consumed exactly once cross-process on one
host/shared filesystem, not multi-host. C. PostgreSQL-backed signed
authorization — the same signed record in PostgreSQL
(`PostgresSecurityRegistries.signingAuthorizations`,
`consumeSigningAuthorizationAsync`), consumed exactly once across
hosts sharing one PostgreSQL database; expiry, revocation and
replay are refused, a database outage fails closed with no
in-memory fallback, and one PostgreSQL server (or an operator-run
HA pair) is the arbiter — not production HA proof. A serialized
token alone never authorizes signing in any form. The
duplicate-signing burn follows the same split: file burn registry
on one host/shared filesystem (not multi-host), PostgreSQL burn
registry shared
across hosts sharing one PostgreSQL database.
- Simulations are labelled per scenario above; anything not labelled
  real did not touch a network.

Judge page: `judge.html` (problem, why Stellar, architecture, advantages, reproduction, demo verification, limits).
