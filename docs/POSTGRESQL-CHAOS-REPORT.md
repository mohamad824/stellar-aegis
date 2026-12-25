# PostgreSQL chaos — Stellar Praesidium real independent validation (25 Dec 2026)

Baseline commit `d1e2371c87805589075c0bbd09c30c0c7ccad641`, clean clones in /tmp,
Node v24.22.1, npm 10.9.4, cargo/rustc 1.100.1, Linux x86_64, no Docker.
Reviewers were separate operator-run agents, NOT external reviewers; pilot 0.
Video held, BUIDL not submitted, no mainnet.

Embedded PostgreSQL (no Docker in VM): JS PG suite 16/16, Rust PG 15/15,
race 8/32/100/200 clients exactly 1 winner (suite), partition fail-closed,
crash SIGKILL rollback/idempotent (suite). Physical primary failover,
replication lag, split-brain on separate hosts: NOT TESTED (single host).
