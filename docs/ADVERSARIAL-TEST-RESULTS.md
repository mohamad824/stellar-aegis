# Adversarial results — Stellar Praesidium real independent validation (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: d1e2371c87805589075c0bbd09c30c0c7ccad641
timestamp: 2026-12-25
reproduction: clean-clone probe run at baseline commit; matrix/commands recorded in body
result: probe matrix A-E results in body; XDR tamper 9/10 refused, receipt tamper 5/5 detected
validation: operator-run
historical-reason: dated operator-run validation report (25 Dec 2026, baseline d1e2371); kept as evidence, superseded by later reports
-->

Baseline commit `d1e2371c87805589075c0bbd09c30c0c7ccad641`, clean clones in /tmp,
Node v24.22.1, npm 10.9.4, cargo/rustc 1.100.1, Linux x86_64, no Docker.
Reviewers were separate operator-run agents, NOT external reviewers; pilot 0.
Video held, BUIDL not submitted, no mainnet.

Probe matrix A-E (public API): duplicate/concurrent 100x + 8 processes = 1
winner; XDR tamper 9/10 refused (10th = passphrase-only, bytes identical);
forged verdict/replay/reissue auth refused, wallet called once; receipt
tamper 5/5 detected; UNKNOWN never CONFIRMED/reissued; restart in-flight
-> UNKNOWN; malformed XDR/amounts refused. Findings/fixes in audit report.
