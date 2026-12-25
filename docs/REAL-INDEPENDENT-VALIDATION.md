# Real independent validation — Stellar Praesidium real independent validation (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: d1e2371c87805589075c0bbd09c30c0c7ccad641
timestamp: 2026-12-25
reproduction: clean-clone probe run at baseline commit; matrix/commands recorded in body
result: PARTIALLY VALIDATED (not independently validated); JS 266 pass baseline, post-fix 271; criterion 11 outside reviewer NOT met
validation: operator-run
historical-reason: dated operator-run validation report (25 Dec 2026, baseline d1e2371); kept as evidence, superseded by later reports
-->

Baseline commit `d1e2371c87805589075c0bbd09c30c0c7ccad641`, clean clones in /tmp,
Node v24.22.1, npm 10.9.4, cargo/rustc 1.100.1, Linux x86_64, no Docker.
Reviewers were separate operator-run agents, NOT external reviewers; pilot 0.
Video held, BUIDL not submitted, no mainnet.

## Verdict: PARTIALLY VALIDATED (not INDEPENDENTLY VALIDATED)
No external reviewer reproduced this; author-team agents ran it. Criteria 1-10
largely met in tested scope; criterion 11 (outside reviewer) NOT met.

Baseline: JS 266 pass/0 fail/16 skipped (PostgreSQL in CI/embedded run),
Rust 62/62, parity 100,000 vectors JS+Rust EXECUTED, PG JS 16/16 Rust 15/15
embedded server, cargo-fuzz 622,315 runs/61s no crash, testnet anchor live.
Findings fixed after baseline: see SECURITY-AUDIT-REPORT.md. Post-fix JS 271 pass.
