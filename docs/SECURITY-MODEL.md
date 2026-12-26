# Security Model — guarantees and limitations

<!-- docs-consistency: v1
status: current
commit: 646d028
timestamp: 2026-12-25T10:40:00Z
reproduction: npm run demo:core && npm test
result: synchronized to anchor a07e01d; JS 507 pass / 0 fail / 18 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

Guarantees (tested): fail-closed policy decisions; single-winner
idempotency under concurrent requests; single-use fingerprint-bound
execution authorization (replay, expiry, network/asset/destination
mismatch refused); UNKNOWN never blindly reissued; tampered receipts
rejected; missing/conflicting ledger evidence yields UNVERIFIED,
never false success; database/store failure fails closed;
Praesidium never holds or exposes signing keys.

Limitations (not overstated): an in-process gate is not a
multi-host security boundary; a serialized authorization token does
not by itself authorize signing; local chaos tests are not
production chaos testing; testnet success is not mainnet production
evidence; an operator who bypasses Praesidium is outside its
guarantees. Detail: SECURITY.md, docs/SECURITY_MODEL.md,
THREAT-MODEL.md, docs/PILOT-SECURITY-REPORT.md.
