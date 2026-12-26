# Demo instructions — Stellar Praesidium (no video; held by Zul)

<!-- docs-consistency: v1
status: current
commit: 2480274
timestamp: 2026-12-25T01:40:23Z
reproduction: python3 -m http.server (serve repo root; steps in body)
result: n/a — living instructions, no measured result claimed here
validation: operator-run
-->

**Secure Every Payment. Recover Every Failure.**

## 60-second judge path (browser, no install)
Serve the repo root statically (e.g. `python3 -m http.server`) or open
the published demo, then:
1. `index.html` → **Run 12-scenario Failure Simulator** — outcomes are
   computed live by the production `validateAssurance` in your
   browser (simulation fixtures, labelled; not testnet proof).
2. **Real testnet evidence (10 scenarios)** — rows fetched from
   `docs/TESTNET-EVIDENCE-10.json`, verifier-checked in-page; click a
   tx hash to check it on stellar.expert.
3. `verify.html` → **Load sample bundle** → VERIFIED with head hash,
   binding and ledger links. Change one character → INVALID.
   Download `docs/sample-receipt.json` /
   `docs/sample-evidence-bundle.json` and verify them offline.
4. **Live Horizon check** — live testnet account read (labelled live;
   offline shows UNVERIFIED, never GO).

## CLI verification (no trust in the app)
```
node bin/praesidium-verify.mjs docs/sample-evidence-bundle.json --network testnet
node bin/praesidium-verify.mjs docs/TESTNET-EVIDENCE-10.json --network testnet --expected-head 39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467 --expected-count 10  # without the pinned head the verdict is UNANCHORED (exit 3) by design
node bin/praesidium-verify.mjs docs/sample-receipt.json --network testnet
```
Exit 0 VERIFIED · 1 INVALID · 3 INCOMPLETE/EXPIRED/UNVERIFIED.
An internal receipt is NOT proof of payment; verify each ledger hash
on Horizon/explorer independently.

## Reproduce the testnet demo (operator script, ephemeral keys)
```
npm ci
node demo/testnet-demo-10.mjs   # writes docs/TESTNET-EVIDENCE-10.json
```
Praesidium product never holds keys/signs/submits; the script plays the
operator with throwaway testnet accounts and signs outside Praesidium.
Real vs simulation vs fault-injection is labelled per scenario.

## Full test reproduction
See `docs/INDEPENDENT-VALIDATION.md` §5 and TEST-RESULTS.md.
Honest limits: pilot 0, no independent reviewer/audit, traction 0/0,
not production-ready, single-server PostgreSQL simulation.
