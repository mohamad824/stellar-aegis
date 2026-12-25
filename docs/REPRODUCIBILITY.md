# Reproducibility — Stellar Praesidium real independent validation (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: d1e2371c87805589075c0bbd09c30c0c7ccad641
timestamp: 2026-12-25
reproduction: npm ci && npm test; cargo test (rust/); npm run validate && npm run pilot
result: baseline JS 266 pass/16 skipped, post-fix 271; Rust 62/62 (recorded in body)
validation: operator-run
historical-reason: dated report (2026-12-25); kept as evidence, superseded by later reports where applicable
-->

Baseline commit `d1e2371c87805589075c0bbd09c30c0c7ccad641`, clean clones in /tmp,
Node v24.22.1, npm 10.9.4, cargo/rustc 1.100.1, Linux x86_64, no Docker.
Reviewers were separate operator-run agents, NOT external reviewers; pilot 0.
Video held, BUIDL not submitted, no mainnet.

git clone https://github.com/mohamad824/stellar-praesidium && cd stellar-praesidium
git checkout d1e2371 (baseline) — fixes land after; check git log.
npm ci && npm test   # baseline 266 pass/16 skipped; post-fix 271
cd rust && cargo test # 62/62
npm run validate && npm run pilot
bash scripts/verify-testnet-anchor.sh
Reviewer package: docs/INDEPENDENT-VALIDATION.md + REVIEWER-RESULT-TEMPLATE.md.
External reviewer: still none — publish pass or fail with commit/commands.
