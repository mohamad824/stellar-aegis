# Soroban validation — Stellar Praesidium real independent validation (25 Dec 2026)

Baseline commit `d1e2371c87805589075c0bbd09c30c0c7ccad641`, clean clones in /tmp,
Node v24.22.1, npm 10.9.4, cargo/rustc 1.100.1, Linux x86_64, no Docker.
Reviewers were separate operator-run agents, NOT external reviewers; pilot 0.
Video held, BUIDL not submitted, no mainnet.

Contract above, anchor VERIFIED 12/12 via scripts/verify-testnet-anchor.sh
(prior run, re-checked tx on Horizon this run). Duplicate anchor ->
Contract #2, unauthorized -> Contract #1 by simulation only; nothing
signed/submitted this run. Instance frozen to 1 anchor (ephemeral secret
discarded) — anchor proves digest existed, not content truth.
