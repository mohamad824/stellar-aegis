# Blind validation — 2026-12-25

<!-- docs-consistency: v1
status: historical
commit: 711efa269ab13307d296be83577ca15750a12910
timestamp: 2026-12-25
reproduction: git clone --depth 1 https://github.com/mohamad824/stellar-aegis
result: blind operator-run findings recorded in body; not external review
validation: operator-run
historical-reason: dated report (2026-12-25); kept as evidence, superseded by later reports where applicable
-->

**Blind operator-run, not external independent reviewer.** Run by the
project operator's agent from a clean clone, without reading README,
CLAIMS, TEST-RESULTS, INDEPENDENT-VALIDATION, or other claims/results
documentation before testing. Only `package.json`, source code, and
public APIs/CLI were inspected. This is **not** external validation
and must not be cited as such. Pilot count remains 0; nothing was
signed, submitted, or paid.

Base commit tested: `711efa269ab13307d296be83577ca15750a12910`
Environment: Node v24.22.1, npm 10.9.4, cargo 1.100.1.

## Commands and results (clean clone, pre-fix)

| Command | Exit | Result |
|---|---|---|
| `git clone --depth 1 https://github.com/mohamad824/stellar-aegis` | 0 | commit `711efa2` |
| `npm ci` | 0 | 56 packages |
| `npm run validate` (cargo not on PATH) | 1 | JS PASS, Rust FAIL (`cargo: not found` — environment, not code), evidence verifier PASS, demo PASS |
| `PATH=$HOME/.cargo/bin:$PATH npm run validate` | 0 | 4/4 PASS: JS 123 pass / 0 fail / 16 skipped (no `AEGIS_PG_URL`), Rust 57 pass / 0 fail, sample evidence verifier PASS, demo PASS |
| `npm run pilot` | 0 | first reservation made, duplicate attempt refused (`reserved:false`), 5 simulator scenarios, nothing signed/submitted (dry run, not a pilot) |
| `node bin/aegis-verify.mjs <valid bundle>` | 0 | `VERIFIED` |
| `node bin/aegis-verify.mjs <amount-tampered bundle>` | 1 | `INVALID` |
| `node bin/aegis-verify.mjs docs/TESTNET-EVIDENCE-10.json` | 0 | `VERIFIED` (warning: head taken from document itself) |
| same + `--expected-head 000…0` | 1 | `INVALID` |
| `node bin/aegis-verify.mjs <empty bundle>` | 0 | **`VERIFIED` — defect, see below** |

## Adversarial checks (public APIs only, 65 checks)

Passed (fail-closed as expected): duplicate reservation; same
idempotency key with different payout; no-key similar payout without
confirmation; intra-plan duplicate (no partial reservation);
malformed amounts (`0`, `-1`, 8 decimals, `1e3`, whitespace);
settlement evidence rejected for +1 stroop, wrong destination/sender,
failed tx, stale (>10 min) and future fetch time, partial operation
list, hash-type memo, ambiguous duplicate operations, network
mismatch/unknown network, malformed hash, missing `fetchedAtMs`;
settlement replay idempotent, one ledger operation cannot settle two
reservations, conflicting evidence after settlement refused, settled
record cannot be released, unknown reservation refused; receipt
amount/status tamper and stale receipt rejected; replay registry
rejects exact replay and one operation proving two payments; bundle
tamper/truncation/wrong head/wrong count (floor)/wrong network
rejected; hash-chain tamper and truncation vs anchored head
rejected; unknown recovery class escalates with no reissue;
unauthorized repair, repair without auth/hash, stale precondition
evidence, reissue without operator authorization, and garbage
settlement proof all refused; signing gate refuses empty plan,
missing/garbage XDR, issuing authorization for an unbound plan,
plain `{ok:true}` verdicts, and serialized authorization copies.

Observations (by design, not defects): a similar payout under a
*new* idempotency key reserves successfully (distinct key = distinct
payment; similarity confirmation applies only to keyless payouts);
receipt integrity is a hash seal, not a signature — anyone can reseal
a fabricated `VERIFIED` receipt, so `VERIFIED` means internal
consistency only and needs an externally anchored head/count plus
independent ledger checking (the verifier disclaimer states this);
`reservePlan` on an empty plan returns `reserved:true` with zero
reservations (signing gate still refuses empty plans).

## Defect found and fixed

The JS evidence verifier (`src/verifier.mjs`, used by
`bin/aegis-verify.mjs`) was weaker than the Rust kernel verifier
(`rust/src/evidence.rs` `verify_entries`). All of the following
returned `VERIFIED` in JS pre-fix and are rejected by Rust:
empty bundle (0 receipts); `issuedAtMs` going backwards across
entries; receipt issued after bundle `exportedAtMs`; anchored
`expectedCount` smaller than actual (extra entries accepted);
missing `receiptCount`; missing `headDigest`; missing/negative
`exportedAtMs`; `VERIFIED` receipt with a non-hex `transactionHash`
in a bundle. Additionally, a bundle/receipt dated one year in the
future returned `VERIFIED` (freshness was only relative).

Fix: `src/verifier.mjs` now mirrors the Rust checks (empty →
`INCOMPLETE`; required well-formed count/head/export time; exact
anchored count; monotonic `issuedAtMs`; issued ≤ exported; hex64
chain digests and transaction hash; malformed identity fields;
100k receipt cap) and rejects future-dated export/issue timestamps
(>60 s clock skew, matching settlement-evidence handling), in both
bundle and single-receipt paths. Receipt-level `verifyReceipt` is
unchanged (its cross-language digest vector intentionally allows a
non-hex hash; the verifier layer now enforces hash format).
Regression test added to `test/verifier.test.mjs`;
`scripts/validate.mjs` expected JS count updated 123 → 124.

## Post-fix verification

| Command | Exit | Result |
|---|---|---|
| `npm test` | 0 | 124 pass / 0 fail / 16 skipped |
| `cargo test --manifest-path rust/Cargo.toml` | 0 | 57 pass / 0 fail |
| `npm run validate` (cargo on PATH) | 0 | 4/4 PASS |
| `npm run pilot` | 0 | duplicate refused, nothing signed/submitted |
| parity-gap reproduction script | 0 | all 13 cases now `INVALID`/`INCOMPLETE` |

Skipped: 16 JS tests require `AEGIS_PG_URL` (Postgres) and were not
run; multi-host/Postgres behavior is unverified by this run. No
network, testnet, or mainnet interaction was performed.
