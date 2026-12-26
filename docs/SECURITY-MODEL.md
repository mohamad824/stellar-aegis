# Security Model — guarantees and limitations

<!-- docs-consistency: v1
status: current
commit: 8fb1616
timestamp: 2026-12-26
reproduction: npm run demo:core && npm test
result: synchronized to anchor 8fb1616; JS 595 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

Guarantees (tested): fail-closed policy decisions; single-winner
idempotency under concurrent requests; single-use fingerprint-bound
execution authorization (replay, expiry, network/asset/destination
mismatch refused); UNKNOWN never blindly reissued; tampered receipts
rejected; missing/conflicting ledger evidence yields UNVERIFIED,
never false success; database/store failure fails closed;
Praesidium never holds or exposes signing keys.

Limitations (not overstated): the in-process unsigned gate is not
a multi-host security boundary; file-backed signed authorization
and file burn are one host/shared filesystem, not multi-host;
PostgreSQL-backed forms are shared across hosts using the same
PostgreSQL database, not proof of production HA; a serialized authorization token does
not by itself authorize signing; local chaos tests are not
production chaos testing; testnet success is not mainnet production
evidence; an operator who bypasses Praesidium is outside its
guarantees. Detail: SECURITY.md, docs/SECURITY_MODEL.md,
THREAT-MODEL.md, docs/PILOT-SECURITY-REPORT.md.

Signing scope (A/B/C): A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; this is not proof of production HA.
