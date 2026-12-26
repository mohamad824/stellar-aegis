# Demo — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 20c577a
timestamp: 2026-12-25T20:40:00Z
reproduction: npm run judge:path && npm run demo && node scripts/docs-consistency.mjs
result: synchronized to anchor 20c577a; JS 597 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

**Secure Every Payment. Recover Every Failure.**

Version 0.2.0 · Repo: https://github.com/mohamad824/stellar-praesidium ·
Demo: https://mohamad824.github.io/stellar-praesidium/
JS suite: 597 pass / 0 fail / 31 skipped (PostgreSQL suites run in CI).

Judge one-pager: [`docs/JUDGE-BRIEFING.md`](docs/JUDGE-BRIEFING.md).
Video held by Zul; everything below is runnable without it.

Browser: https://mohamad824.github.io/stellar-praesidium/ opens with
a 60-second Validate → Execute (duplicate rejected) → Recover
UNKNOWN → Verify flow computed live by the production engine in the
page (simulation fixtures labelled), followed by P0/P1 cards, the
critical-path benchmark table (`npm run bench -- --write`,
docs/BENCHMARKS.md, operator-run), the 12-scenario simulator, real
testnet evidence, and the verification portal.

## Judge path: 4 stages, one run (start here)

```sh
npm ci
npm run judge:path   # exit 0 only if 4/4 PASS; --json available
```

One offline, deterministic run (`scripts/judge-path.mjs`, Node only —
no network, PostgreSQL, Rust, or keys) through the production
engines: (1) payment succeeds, (2) duplicate rejected, (3) UNKNOWN
investigated and resolved by ledger proof with zero reissues,
(4) missing-trustline failure repaired via unsigned repair plan and
staged repair verification. Evidence in this run is labelled
**local simulation** (fixtures; nothing signed/submitted/settled);
real testnet counterparts S1/S4+S10/S6+S7/S3 in
`docs/TESTNET-EVIDENCE-10.json` are referenced, not contacted.

## Judge demo: 9 scenarios, < 3 minutes

```sh
npm ci
node demo/judge-demo.mjs            # live testnet anchor read-back (scenario 9)
node demo/judge-demo.mjs --offline  # no network; scenario 9 = UNVERIFIED
node demo/judge-demo.mjs --json     # machine-readable result
```

Scenarios run the production engines in `src/` (no Praesidium mocks) and
print PASS / UNVERIFIED / FAIL with per-scenario timing; exit 1 on any
FAIL. Scenarios 1–8 are offline with deterministic fixture evidence
(labelled simulated where account/ledger evidence is fixture data):
nothing is signed, submitted, or settled, and no payment is claimed.

1. **GO** — valid payment validated + reserved (GO is not a guarantee).
2. **WILL FAIL trustline** — destination has no trustline:
   `WILL_FAIL(DESTINATION_NO_TRUSTLINE)` + repair, before any signing.
3. **Duplicate blocked** — exact replay blocked; 120 concurrent
   attempts (20 mutated) → exactly 1 winner.
4. **XDR modified** — envelope swapped after validation → final gate
   **DO NOT SIGN**, no signing authorization; untouched XDR passes.
5. **UNKNOWN** — uncertain outcome held `WAIT_NO_RETRY`, never
   blind-retried or blind-reissued.
6. **Recovery ledger** — UNKNOWN resolves only via reservation-bound
   ledger proof; forged ledger evidence rejected.
7. **Receipt** — sealed receipt + evidence bundle verified
   (`UNKNOWN/not_proven`: binds the decision, claims no settlement).
8. **Tamper rejected** — forged receipt/bundle/proof/certificate
   INVALID; proof replay = REPLAY.
9. **Testnet anchor** — existing Soroban anchor read back live
   (RPC `get/count/has/submitter` + Horizon). Unreachable network or
   `--offline` reports **UNVERIFIED**, never PASS.

## Testnet anchor (real; verify read-only, do not redeploy)

- Contract `CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB`:
  https://stellar.expert/explorer/testnet/contract/CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB
- Anchor tx `721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44`
  (ledger 6427279):
  https://stellar.expert/explorer/testnet/tx/721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44
- Verify: `scripts/verify-testnet-anchor.sh` (exit 0 VERIFIED /
  1 MISMATCH / 2 UNVERIFIED; signs and submits nothing).
- Deployment vs invocation vs verification:
  [`docs/TESTNET-DEPLOYMENT.md`](docs/TESTNET-DEPLOYMENT.md).
  `scripts/deploy-testnet.sh` is a dry run by default; `--execute`
  deploys a *new* instance with a different contract ID.

## Judge testnet E2E + live dual-Horizon (real; verify read-only)

One testnet path — success -> duplicate rejected -> UNKNOWN
investigated -> recovery — settled only on dual-source (SDF +
Tatum) proof, operator-run, pilot 0:
[`docs/JUDGE-TESTNET-E2E-20261225.md`](docs/JUDGE-TESTNET-E2E-20261225.md).
Judge one-line refetch of every recorded hash from both sources:

```sh
node scripts/verify-judge-e2e.mjs   # exit 0 = 7/7 hashes dual-corroborated
node scripts/dual-horizon-live.mjs  # testnet SDF+Tatum, mainnet SDF+LOBSTR+Tatum
```

## Final judge demo: one flow, 7 steps (`demo:60-7`)

```sh
npm run demo:60-7              # offline SIMULATION
npm run demo:60-7 -- --testnet # + read-only TESTNET anchor read-back
npm run demo:60-7 -- --json    # machine-readable flow/phases/verdict
```

One story, canonical workflow **VALIDATE → PROTECT → RECOVER →
VERIFY**: **PROBLEM** (replayed payout / UNKNOWN outcome
double-pays if retried blindly) → **PROTECT** (GO + reserved
once, duplicate BLOCKED) → **RECOVER** (UNKNOWN held, blind
retry/reissue REFUSED) → **VERIFY / SETTLEMENT_PROOF** (reservation-bound
ledger evidence settles, wrong-amount evidence rejected, sealed
receipt VERIFIED, tampered receipt REJECTED). All seven steps are
labelled **SIMULATION** (fixture evidence; nothing signed,
submitted, or settled); the optional **TESTNET** read-back
verifies the existing anchor tx only and explicitly does not
prove settlement of the demo payment. Report:
`docs/PRODUCTION-FAILURE-AND-JUDGE-DEMO-20261226.md`.

## Other demo surfaces

```sh
npm run demo        # end-to-end simulated fixture walkthrough
npm test            # full test suite (incl. judge-demo tests)
node bin/praesidium.mjs verify docs/TESTNET-EVIDENCE-10.json
```

Real testnet evidence (10 scenarios, hash-chained; head is the anchored
hash): `docs/TESTNET-EVIDENCE-10.json`. Browser path and CLI
verification: [`docs/DEMO-INSTRUCTIONS.md`](docs/DEMO-INSTRUCTIONS.md).

Honest limits: pilot 0, independent reviewer 0, traction 0, no
security audit, not production-ready; testnet only; simulations
labelled, never presented as settlement. PostgreSQL evidence
includes operator-run physical two-VM chaos PASSes (latest run
51876357366, 26 Dec 2026; earlier verdict 16/16 run 51739053477;
chassis/AZ anti-affinity not guaranteed) and one-host chaos
48/48 (CI run 51877068480: gray blackhole, thundering herd,
same-node crash recovery), not a production multi-server
deployment; an automated failover controller with durable
PostgreSQL fencing authority is tested, but there is no real
multi-host orchestrator and production HA is not proven.
