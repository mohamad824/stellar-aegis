# Security Model — Stellar Praesidium (25 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: 22952bd
timestamp: 2026-12-25T08:00:16Z
reproduction: ./verify.sh && npm test
result: fail-closed boundaries documented; pilot 0, no independent audit
validation: operator-run
-->

Guarantees (under documented assumptions): fail-closed validation,
UNKNOWN never becomes confirmed/failed silently, duplicate reservation
refused atomically, signing authorization one-time in-process bound to
exact XDR + pinned passphrase, evidence tamper/replay detected offline.

Non-guarantees: GO/SAFE is not a guarantee of settlement; a signature
proves integrity relative to a pinned key, not truth of claims; an
operator signing outside Praesidium bypasses all controls; two-VM
chaos is not production HA (anti-affinity not guaranteed); Horizon is
trusted for ledger reads (mitigated by dual-source agreement);
testnet evidence is not mainnet proof. Full model: SECURITY.md,
THREAT-MODEL.md. No independent audit has occurred.
