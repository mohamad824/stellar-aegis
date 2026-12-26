<!-- docs-consistency: v1
status: historical
commit: 3a6c643
timestamp: 2026-12-26
reproduction: npm test; AEGIS_PG_URL=<postgres> AEGIS_PG_REQUIRE=1 node --test test/postgres-final-hardening.test.mjs test/multi-instance-failure.test.mjs; cargo test --manifest-path rust/Cargo.toml; npm run judge:path; npm run docs:check
result: JS 569 pass / 0 fail / 31 skipped without AEGIS_PG_URL; JS PostgreSQL 28/28 and multi-instance PG executed against embedded PostgreSQL locally (CI: postgres:17); Rust 62 pass / 0 fail, Rust PostgreSQL 15/15; judge:path 4/4 PASS; pilot 0, independent reviewer 0, security audit 0, production HA not proven
validation: operator-run
historical-reason: dated stage report at anchor 3a6c643 (26 Dec 2026); superseded as current claim by anchor 9797949 truth audit, body preserved as dated evidence
-->

# Mission Hardening 9/10 — 26 Dec 2026

Anchor `3a6c643`. Canonical workflow: **VALIDATE → PROTECT →
RECOVER → VERIFY**. Operator-run evidence only: pilot 0,
independent reviewer 0, security audit 0 (none performed or
claimed), production HA not proven, not production-ready. Video
held; no BUIDL submitted for this work.

## Measured results (actual, this anchor)

| Suite | Command | Result |
|---|---|---|
| JS (no `AEGIS_PG_URL`) | `npm test` | JS suite: 569 pass / 0 fail / 31 skipped |
| JS PostgreSQL | `AEGIS_PG_REQUIRE=1 node --test test/postgres-final-hardening.test.mjs` | 28/28 pass, 27 EXECUTED markers (embedded PostgreSQL locally; postgres:17 in CI) |
| Multi-instance PG | same run, `test/multi-instance-failure.test.mjs` | executed 1/8 winners with PG; honest skip without |
| Rust kernel | `cargo test --manifest-path rust/Cargo.toml` | 62 pass / 0 fail |
| Rust PostgreSQL | `cargo test --features postgres` with `AEGIS_PG_URL` | 15/15 PG tests pass |
| Judge path | `npm run judge:path` | 4/4 PASS |
| Independent reproduction | `RIVF_SEED=<fresh> bash verify.sh` | PASS, blind cases 80/80 (operator-run, not independent validation) |

Skipped is stated honestly: 31 skipped without a PostgreSQL
server are suites that did not run, not passes. The previous
multi-instance PG variant returned PASS when not run; it is now a
real skip (hard failure under `AEGIS_PG_REQUIRE=1`).

## Category table

| Category | Gap found | Fix | Regression evidence |
|---|---|---|---|
| Async/sync registry safety (P0) | Sync signing/policy/firewall consumers accepted Promise-returning (PostgreSQL) registries; a truthy Promise read as a successful burn | Sync consumers refuse branded-async registries before any write and fail closed on unbranded Promise returns; explicit `verifyApprovalAsync`, `register/consumeSigningAuthorizationAsync`, `evaluatePolicyAsync`, `evaluateFirewallAsync` | `test/hardening-9.test.mjs` P0-1 tests |
| Capability/durability labelling (P0/P1) | Memory registries could claim shared/durable; plain `{persistent:true}` spoofed gates | Module-private WeakMap brand (`src/capability.mjs`); honest scopes `in-process-memory` / `single-host-file` / `single-host-sqlite-file` / `postgres-shared`; gates read the brand, never caller flags | hardening-9 spoof + labelling tests |
| Key identity/revocation (P0) | `signature.keyId` trusted from the payload; tampering it dodged revocation | `keyId` derived from `publicKeyHex` (`operatorKeyIdOf`); mismatch refused (`KEY_ID_MISMATCH`) in operator-auth, payment-intent, signing authorizer, key registry | hardening-9 P0-2 tests |
| PostgreSQL transaction integrity (P0) | Bare `Client` misclassified as Pool (both expose `connect()`), concurrent transactions interleaved on one connection; 32-bit `hashtext` locks; broken pool conns returned to pool; ambiguous COMMIT indistinguishable; no lock timeout | `isPgPool` detection + per-client mutex + nested refusal; `hashtextextended` in JS and Rust; `release(err)` on broken conns; `CommitAmbiguousError` (`COMMIT_AMBIGUOUS`, `outcomeUnknown`) + `receiptRegistrationStatus` reconciliation; `SET LOCAL lock_timeout`; transaction-hash 64-hex lowercase normalisation | hardening-9 P0-3 tests; PG bare-client + lock-timeout tests |
| Multi-process receipt races A/C/D/E/F/H | Same-receipt storm, barrier start, crash mid-register, loser-row absence, timeout distinguishability, operation/idempotency races unproven | Child modes `same/barrier/operation/idempotency/payment-e/crash-mid`; 16-process identical-receipt storm, 32-process barrier, SIGKILL mid-transaction rollback + retry, loser rows absent in all identity namespaces, `55P03` vs conflict verdict | 7 new EXECUTED markers, required in CI (`ci.yml`, `database-integrity.yml`) |
| Production REST gate (P1) | `createRestHandler` bypassed server gate; auth/durable guard/idempotency/rate-limit optional; unknown options ignored; env booleans loose (`Production`, whitespace, `yes`) | Gate enforced in handler; branded-durable guard required; unknown options refused; strict `parseEnvBoolean`; CLI `:memory:` labelled in-process/not shared/not durable | hardening-9 production-gate + env tests |
| Clock/TTL/policy fail-closed (P1) | NaN clocks/TTLs/`requiredApprovals` could pass comparisons | Finite/non-negative validation across operator-auth, payment-intent, ecosystem, top5, verifier, independent verifier, chain, assurance, webhook, guard TTL | hardening-9 NaN test |
| Recovery/submission state (P1) | `RecoveryMachine` overwrote existing state file; resume accepted illegal transitions; tracker evidence could override payout/hash | Constructor refuses existing file; resume validates transition legality; evidence whitelist in `confirm()`/`fail()` | hardening-9 recovery/tracker tests |
| Execution authorization (P1) | Deterministic nonce; unbounded/NaN TTL; forged `decisionDigest` accepted | Random 32-byte nonce; TTL finite, positive, ≤1h; digest recomputed; future-issued refused | hardening-9 execution-gate test |
| Receipt identity parity (P1) | Memory registry partially mutated on rejected receipt; uppercase hash treated as different operation | All identities checked before any mutation (PG parity); hash normalised lowercase before digest | hardening-9 receipt test |
| Registry deletion (P1) | Deleted registry file silently reset burn/replay state | Deletion after startup detected and refused for signing/approval/guard file registries | hardening-9 deletion test |
| CI integrity | `database-integrity.yml` ran PG suites with no database (silent skip); `setup-python@v5` unpinned, no timeout/`persist-credentials`; no concurrency | Real postgres:17 + `AEGIS_PG_REQUIRE=1` + markers; setup-python pinned to SHA `a26af69…`, timeout, `persist-credentials: false`; concurrency group with cancel (not on schedule) on all workflows | workflow diffs; CI run on this anchor |
| Docs consistency | Headline regex rejected comma counts; skipped never validated; canonical count never asserted against a real run; anchor ignored dashboard/start/judge/live/compare/workflows; stale 512/JS-16 claims; two workflow headlines | Comma parsing; canonical skipped from `validate.mjs` validated in headlines; `checkRealSuiteCount` via `PRAESIDIUM_JS_RESULT_FILE` and counted assertion inside `npm run validate`; anchor surfaces extended; stale claims corrected (JS 569, PG JS 28/28); one headline VALIDATE → PROTECT → RECOVER → VERIFY | `test/docs-consistency.test.mjs` additions; `npm run docs:check` |

## Remaining limitations (unchanged, stated plainly)

- Pilot 0, independent reviewer 0, security audit 0, traction 0.
- Production HA / multi-host failover not proven; PostgreSQL
  evidence is one server (embedded locally, postgres:17 in CI),
  multi-client/multi-process simulation.
- File registries are single-host/shared-filesystem only; memory
  registries are in-process only and now labelled as such.
- 31 JS tests skip without `AEGIS_PG_URL`; they are not passes.
- Not production-ready. No video produced; no BUIDL submitted.
