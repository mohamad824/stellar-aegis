# Rust/JS interface contract

<!-- docs-consistency: v1
status: current
commit: 2480274
timestamp: 2026-12-25T01:40:23Z
reproduction: n/a — living reference document; currency checked by node scripts/docs-consistency.mjs
result: n/a — living reference document, no measured result claimed here
validation: operator-run
-->

Rust kernel owns decisions; JS owns Horizon/XDR transport and must not
re-decide. Shared semantics (parity vectors in rust/tests/top5_parity.rs
and test/top5-parity.test.mjs — identical constants):
- Risk precedence: FAIL > UNVERIFIED > RISKY > GO; only GO may sign;
  UNVERIFIED (missing/stale evidence) never authorizes.
- Lifecycle transitions DRAFT..RELEASED identical tables both sides;
  UNKNOWN never returns to DRAFT/reissue.
- Hash chain: canonical JSON (sorted keys, no whitespace), entry hash =
  SHA256("stellar-praesidium/chain/v1\n" + canonical(entry-without-hash)),
  genesis prev = 64 zeros. Same vector hashes both languages.
- Amounts: stroops i128/BigInt, >7 decimals rejected, never float.
- Receipt canonical bytes/digest: pre-existing cross-language vector.
JS-only: XDR parsing/binding, Horizon fetch, StrKey checksum (kernel
checks G-shape fail-closed). Rust-only: PG transactional store.
Disagreement = bug; parity test failure blocks release.
