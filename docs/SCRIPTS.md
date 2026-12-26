# Scripts — who needs which command

<!-- docs-consistency: v1
status: current
commit: 7bc9f5d
timestamp: 2026-12-26T11:23:00Z
reproduction: npm run demo:60 && npm test && node scripts/docs-consistency.mjs
result: JS 611 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->


Judges need exactly two: `npm run demo:60` (60-second offline demo) and
`npm run validate:full` (full validation). Everything else is engineering
tooling, grouped below; nothing here is required to evaluate the product.
A regression test asserts every `package.json` script appears in exactly
one group, so this map cannot silently drift.

## Judge — the only commands a judge needs

- `npm run demo:60` — `node scripts/judge-path.mjs`
- `npm run judge:path` — `node scripts/judge-path.mjs`
- `npm run validate:full` — `node scripts/docs-consistency.mjs && node scripts/validate.mjs`
- `npm run judge` — `node scripts/judge-60.mjs`
- `npm run demo` — `node bin/praesidium.mjs demo`

## Developer — build, test, typecheck, docs

- `npm run test` — `node --test`
- `npm run typecheck` — `tsc --noEmit -p tsconfig.json`
- `npm run docs:check` — `node scripts/docs-consistency.mjs`
- `npm run validate` — `node scripts/validate.mjs`
- `npm run validate:judge` — `node scripts/judge-60.mjs`
- `npm run reproduce:one` — `bash verify.sh`
- `npm run demo:judge` — `node demo/judge-demo.mjs`
- `npm run demo:core` — `node scripts/core-workflow-demo.mjs`
- `npm run demo:60-7` — `node scripts/demo-60-7.mjs`
- `npm run demo:a-g` — `node scripts/demo-a-g.mjs`
- `npm run demo:market-fit` — `node scripts/market-fit-demo.mjs`
- `npm run bench` — `node bin/praesidium.mjs benchmark`
- `npm run bench:check` — `node bin/praesidium.mjs benchmark --quick --check`
- `npm run bench:v2` — `node demo/bench-v2.mjs`
- `npm run bench:critical` — `node scripts/benchmark-critical.mjs`
- `npm run bench:scale` — `node scripts/benchmark-scale.mjs`
- `npm run bench:cpu` — `node scripts/benchmark-cpu.mjs`
- `npm run bench:network` — `node scripts/benchmark-network.mjs`
- `npm run evidence:metrics` — `node scripts/evidence-metrics.mjs`
- `npm run evidence:manifest` — `node scripts/evidence-manifest.mjs --generate`
- `npm run evidence:verify` — `node scripts/evidence-manifest.mjs --verify`
- `npm run compare:ecosystem` — `node scripts/comparative-validation.mjs`
- `npm run wtp:analyze` — `node scripts/wtp-analyze.mjs`
- `npm run readiness:gate` — `node scripts/readiness-gate.mjs`
- `npm run readiness:final` — `node scripts/final-readiness.mjs`
- `npm run validate:top5` — `node scripts/top5-validation.mjs`
- `npm run judge:ready9` — `node scripts/judge-ready-9.mjs --write`
- `npm run report:e2e` — `node scripts/stellar-e2e-report.mjs --write`
- `npm run outcomes` — `node demo/distributed2-outcomes.mjs`

## Security — fuzz, mutation, adversarial, parity

- `npm run mutation` — `node scripts/mutation-test.mjs`
- `npm run adversarial:exceptional` — `node scripts/adversarial-exceptional.mjs`
- `npm run verify:differential` — `node scripts/differential-verification.mjs`
- `npm run validate:independent` — `node scripts/independent-validation.mjs`
- `npm run verify:receipt-standalone` — `node scripts/verify-receipt-standalone.mjs`
- `npm run verify:registry` — `node scripts/verify-evidence-registry.mjs`
- `npm run ceremony:key` — `node scripts/key-rotation-ceremony.mjs`
- `npm run ceremony:verify` — `node scripts/key-rotation-ceremony.mjs --verify docs/key-ceremony-evidence-20261225.json`

## Operations — PostgreSQL, chaos, testnet, deployment

- `npm run chaos:multihost` — `node scripts/multihost-chaos.mjs`
- `npm run chaos:netns` — `node scripts/netns-multihost-chaos.mjs`
- `npm run reliability:distributed` — `node scripts/distributed-reliability.mjs`
- `npm run bench:postgres` — `node scripts/benchmark-postgres.mjs`
- `npm run deploy:testnet` — `bash scripts/deploy-testnet.sh`
- `npm run verify:testnet-anchor` — `bash scripts/verify-testnet-anchor.sh`
- `npm run pilot` — `node scripts/pilot.mjs`
- `npm run pilot:self-service` — `node scripts/self-service-pilot.mjs`
- `npm run pilot:testnet` — `node scripts/testnet-pilot.mjs`
- `npm run pilot:validation` — `node scripts/pilot-validation.mjs`
- `npm run verify:pilot` — `node scripts/verify-pilot-evidence.mjs`
- `npm run pilot:sim` — `node scripts/operator-pilot-sim.mjs`
- `npm run operator:100` — `node scripts/operator-100-testnet.mjs`
- `npm run operator` — `node scripts/operator-batch.mjs`
- `npm run dual:live` — `node scripts/dual-horizon-live.mjs`
- `npm run demo:e2e-testnet` — `node scripts/judge-testnet-e2e.mjs`
- `npm run verify:e2e` — `node scripts/verify-judge-e2e.mjs`
- `npm run sdp:smoke` — `node scripts/sdp-live-smoke.mjs`
- `npm run test:postgres:docker` — `node scripts/pg-docker.mjs`
- `npm run setup:guided` — `node scripts/guided-setup.mjs`
- `npm run x402:live` — `node scripts/x402-live-testnet.mjs --write`
