# Evidence verification — Stellar Praesidium real independent validation (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: d1e2371c87805589075c0bbd09c30c0c7ccad641
timestamp: 2026-12-25
reproduction: clean-clone probe run at baseline commit; matrix/commands recorded in body
result: actual results recorded in body at stated commit/date; gate does not re-run
validation: operator-run
historical-reason: dated operator-run validation report (25 Dec 2026, baseline d1e2371); kept as evidence, superseded by later reports
-->

Baseline commit `d1e2371c87805589075c0bbd09c30c0c7ccad641`, clean clones in /tmp,
Node v24.22.1, npm 10.9.4, cargo/rustc 1.100.1, Linux x86_64, no Docker.
Reviewers were separate operator-run agents, NOT external reviewers; pilot 0.
Video held, BUIDL not submitted, no mainnet.

Verifier verdicts VERIFIED/INVALID/INCOMPLETE/EXPIRED/UNVERIFIED exercised:
valid bundle VERIFIED, tamper/head-mismatch INVALID, empty INCOMPLETE
(after earlier fix). Self-sealed forged receipt verifies integrity only;
authenticity requires expected head/anchor/ledger check (documented).
