<!-- docs-consistency: v1
status: current
commit: 752e457
timestamp: 2026-12-25T20:26:34Z
reproduction: npm run bench:scale -- --write
result: scale 1..1000 same workload, SDP+Praesidium ~0.15 ms/instruction ~6000/s local, error rate 0; pilot 0, reviewer 0
validation: operator-run
-->

# Performance benchmark — scale (26 Dec 2026)

Evidence classification used throughout: REAL TESTNET (Stellar testnet
ledger evidence), LOCAL INTEGRATION (real engines/stores on one host),
SIMULATION (deterministic fixtures), MOCK (labelled test doubles).
Author-run and CI results only: independent reviewer 0, external
operator pilot 0, production deployment 0. Nothing here is an audit,
customer adoption, or production-readiness claim.

Runner: `scripts/benchmark-scale.mjs`; raw data + environment in
docs/PERFORMANCE-BENCHMARK.json. Workload: deterministic
SDP-shaped instructions (90% SUCCESS+tx id, 5% PENDING, 5% FAILED)
at 1/10/100/500/1000, identical for both paths.
Baseline is a SIMULATION of mapping-only (`mapSdpPayment` +
`classifySdpOutcome`) — not a measurement of SDP, no SDP weakness
claimed. SDP+Praesidium adds normalize + policy (fingerprint-bound
approval) + idempotency reserve + reconciliation + receipt
issue/verify, all local (no Horizon latency).

Measured (single shared VM, Node 24, error rate 0 at every size):
SDP+Praesidium throughput ~5,900-6,500 instructions/s, p50
~0.13-0.15 ms/instruction, p95 <= ~0.29 ms, p99 <= ~0.56 ms
(small sizes noisier). UNKNOWN recovery resolved 100% to
SETTLED_VERIFIED at every size; local reconcile cost
~0.003-0.14 ms/instruction. Assurance-layer local cost is therefore
~0.15 ms/instruction on this environment — not production capacity,
not end-to-end payment latency. Weekly/manual Performance workflow
runs bench:scale and validates the JSON artifact; it is not a push
gate, so shared-runner variance cannot redden main CI.
