# Judge briefing — Stellar Praesidium (one page)

<!-- docs-consistency: v1
status: current
commit: 2480274
timestamp: 2026-12-25T01:40:23Z
reproduction: node bin/aegis.mjs verify docs/TESTNET-EVIDENCE-10.json (plus paths in body)
result: n/a — living one-page briefing, no measured result claimed here
validation: operator-run
-->

**Secure Every Payment. Recover Every Failure.** Payment assurance
beside the signer: validate before signing, reserve exactly-once, hand
off unsigned XDR only, recover uncertain outcomes from ledger proof —
never blind-retry — and seal verifiable evidence. **Praesidium never holds
keys, never signs, never submits, never custodies.**

## Run this first (< 3 minutes)

```sh
npm ci
node demo/judge-demo.mjs            # 9 scenarios; live anchor read-back
node demo/judge-demo.mjs --offline  # same, anchor labelled UNVERIFIED
scripts/verify-testnet-anchor.sh    # anchor only, read-only, exit 0/1/2
npm test                            # full suite
```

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
`node bin/aegis.mjs verify docs/TESTNET-EVIDENCE-10.json`.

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

- **Pilot 0, independent reviewer 0, traction 0.** This proves controls
  compose and fail closed; it does not prove market adoption.
- **Testnet only.** No mainnet deployment, no live funds moved in the
  judge demo, anchor instance frozen at one anchor (ephemeral deployer
  discarded). An anchor proves commitment, not evidence correctness.
- **Not production-ready, not audited.** Single authorized anchor
  submitter; PostgreSQL multi-host behaviour is simulated on one VM.
- Simulations are labelled per scenario above; anything not labelled
  real did not touch a network.
