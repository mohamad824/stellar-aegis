# Evidence verification — Stellar Praesidium real independent validation (25 Dec 2026)

Baseline commit `d1e2371c87805589075c0bbd09c30c0c7ccad641`, clean clones in /tmp,
Node v24.22.1, npm 10.9.4, cargo/rustc 1.100.1, Linux x86_64, no Docker.
Reviewers were separate operator-run agents, NOT external reviewers; pilot 0.
Video held, BUIDL not submitted, no mainnet.

Verifier verdicts VERIFIED/INVALID/INCOMPLETE/EXPIRED/UNVERIFIED exercised:
valid bundle VERIFIED, tamper/head-mismatch INVALID, empty INCOMPLETE
(after earlier fix). Self-sealed forged receipt verifies integrity only;
authenticity requires expected head/anchor/ledger check (documented).
