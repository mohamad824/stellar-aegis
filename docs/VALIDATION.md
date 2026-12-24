# Independent validation package — Stellar Aegis

**Secure Every Payment. Recover Every Failure.**

Status, stated plainly: **no independent reviewer yet, no customer pilot,
no independent validation or security audit.** This package exists so an
outside reviewer can reproduce everything without us. Operator-run
reproduction is not independent validation.

## Reproduce (clean clone)

```
git clone https://github.com/mohamad824/stellar-aegis
cd stellar-aegis
npm install && npm test          # JS suite incl. P2 property/fault/replay tests
cargo test --manifest-path rust/Cargo.toml   # Rust kernel
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | node bin/aegis-mcp.mjs
```

PostgreSQL transactional store (real server, CI service):
`AEGIS_PG_URL=postgres://... cargo test --manifest-path rust/Cargo.toml --features postgres`
— 8-client race (exactly one winner) + partition fail-closed/heal-blocked
simulation. One server; not production multi-server deployment.

## Reviewer checklist

- [ ] Final gate fails closed on missing sequence metadata (UNVERIFIED)
- [ ] Reissue allowlist only; unknown classes = manual review
- [ ] Same sender + idempotency key never reserves twice, incl. concurrent
- [ ] Settlement proven from ledger, not markSettled alone
- [ ] No signing/submission/key handling anywhere in product path
- [ ] Adapters (wallet/Soroban/x402/PSP/MCP) are unsigned handoffs only

Publish your result (pass or fail) and link it — that publication is the
independent validation this project does not yet have.
