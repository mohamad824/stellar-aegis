# Independent validation package — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 2480274
timestamp: 2026-12-25T01:40:23Z
reproduction: npm install && npm test; cargo test --manifest-path rust/Cargo.toml
result: no independent reviewer, pilot, validation or audit yet (stated in body)
validation: operator-run
-->

**Secure Every Payment. Recover Every Failure.**

Status, stated plainly: **no independent reviewer yet, no customer pilot,
no independent validation or security audit.** This package exists so an
outside reviewer can reproduce everything without us. Operator-run
reproduction is not independent validation.

## Reproduce (clean clone)

```
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium
npm install && npm test          # JS suite incl. P2 property/fault/replay tests
cargo test --manifest-path rust/Cargo.toml   # Rust kernel
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | node bin/praesidium-mcp.mjs
```

PostgreSQL transactional store (real server, CI service):
`AEGIS_PG_URL=postgres://... cargo test --manifest-path rust/Cargo.toml --features postgres`
— verified settlement acceptance matrix, 8/32/100-client and multi-process races (exactly one
winner), concurrent settlement, settlement-vs-release race, expiration,
rollback, reconnect, connection interruption and partition fail-closed
simulation. One server; not production multi-server deployment.

## Reviewer checklist

- [ ] Final gate fails closed on missing sequence metadata (UNVERIFIED)
- [ ] Reissue allowlist only; unknown classes = manual review
- [ ] Same sender + idempotency key never reserves twice, incl. concurrent
- [ ] Settlement proven from ledger (`mark_settled_verified`), not a bare hash alone
- [ ] Staged recovery: unverified/stale repair never permits reissue
- [ ] Receipt integrity/replay: tampered or replayed receipt rejected
- [ ] No signing/submission/key handling anywhere in product path
- [ ] Adapters (wallet/Soroban/x402/PSP/MCP) are unsigned handoffs only
- [ ] XDR tamper after validation rejected (destination/amount/asset/memo/extra op/fee)
- [ ] Gate bypass refused: forged {ok:true} / serialized verdict never signs
- [ ] Duplicate signing refused, incl. re-issued authorization and concurrent attempts
- [ ] Network/account/sequence/reservation binding: mismatch = DO NOT SIGN
- [ ] Submission states explicit; uncertain (UNKNOWN/PENDING) never CONFIRMED, never reissued
- [ ] Machine-readable report docs/INDEPENDENT-VALIDATION.json matches TEST-RESULTS.md

Publish your result (pass or fail) and link it — that publication is the
independent validation this project does not yet have.
