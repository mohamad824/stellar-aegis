# Security Model — Stellar Praesidium (25 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: 077a08e
timestamp: 2026-12-25T08:00:16Z
reproduction: ./verify.sh && npm test
result: fail-closed boundaries documented; pilot 0, no independent audit
validation: operator-run
-->

Guarantees (under documented assumptions): fail-closed validation,
UNKNOWN never becomes confirmed/failed silently, duplicate reservation
refused atomically, unsigned signing authorization one-time
in-process bound to exact XDR + pinned passphrase (signed forms:
file one host/shared filesystem, not multi-host; PostgreSQL shared
across hosts using the same PostgreSQL database, not proof of
production HA), evidence tamper/replay detected offline.

Non-guarantees: GO/SAFE is not a guarantee of settlement; a signature
proves integrity relative to a pinned key, not truth of claims; an
operator signing outside Praesidium bypasses all controls; two-VM
chaos is not production HA (anti-affinity not guaranteed); Horizon is
trusted for ledger reads (mitigated by dual-source agreement);
testnet evidence is not mainnet proof. Full model: SECURITY.md,
THREAT-MODEL.md. No independent audit has occurred.

Signing scope (A/B/C): A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; this is not proof of production HA.
