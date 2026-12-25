# Independent validation — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 2480274
timestamp: 2026-12-25T01:40:23Z
reproduction: reviewer package commands in body; start: npm run validate
result: package for outside reviewer; no independent reproduction published yet
validation: operator-run
-->

**Payment Assurance Infrastructure — Secure Every Payment. Recover Every Failure.**

This document is the package an outside reviewer needs to reproduce,
attack, and judge Stellar Praesidium without help from its author. It is
written *for* independent validation; it is not itself independent
validation.

Status, stated plainly (25 Dec 2026):

- **Customer pilot: 0.** No operator has run Praesidium on a real payout.
- **No independent reviewer, no independent validation, no security
  audit.** Everything reproduced so far is operator-run.
- **Traction: 0** (0 stars / 0 forks at time of writing).
- PostgreSQL evidence is a **multi-client simulation against one real
  server** — not a production multi-server deployment, not physical
  partition/failover, not a database-server restart test.
- Praesidium never signs, never submits, holds no keys and no custody.
  "Praesidium Execute" is an unsigned handoff to the operator's human
  signer outside Praesidium.

If you run this package, please publish the result — pass or fail —
with the exact commit, commands, and outputs. That publication is the
independent validation this project does not yet have. A failed
reproduction is as valuable as a passing one; do not silently fix
things and report a pass.

Companion documents: [VALIDATION.md](VALIDATION.md) (short reviewer
checklist), [FINAL-HARDENING.md](FINAL-HARDENING.md) (operator-run
hardening evidence), [ADVERSARIAL-VALIDATION.md](ADVERSARIAL-VALIDATION.md)
(operator-run adversarial scenarios), [../CLAIMS.md](../CLAIMS.md)
(every claim mapped to evidence and its limit),
[../SECURITY.md](../SECURITY.md), [../ARCHITECTURE.md](../ARCHITECTURE.md),
[../THREAT-MODEL.md](../THREAT-MODEL.md),
[../TEST-RESULTS.md](../TEST-RESULTS.md) (latest operator-run results:
JS 251 pass / 16 skipped locally, Rust 58/58; PostgreSQL JS 16/16 +
Rust 15/15 against a real server; historical `f6191f9`: JS 123, Rust 57),
and the machine-readable report
[INDEPENDENT-VALIDATION.json](INDEPENDENT-VALIDATION.json) (schema,
controls, states, test counts, reproduce commands, limitations).
Signing security: the final gate binds XDR bytes to the validated
plan under a pinned network and issues a one-time in-process signing
authorization; tamper, forged/serialized verdicts and duplicate
signing are refused (`src/signing-gate.mjs`,
`test/signing-and-recovery-states.test.mjs`). Submission states are
explicit (NOT_SUBMITTED/SUBMITTED/PENDING/CONFIRMED/FAILED/UNKNOWN);
uncertain is never confirmed (`src/engines/submission-state.mjs`,
`rust/src/submission.rs`).

---

## 1. What is being validated

Stellar Praesidium is a closed loop around a Stellar payment, in four
modules. GateCheck + SettleBack = Stellar Praesidium.

| Module | Decision it makes | Where |
|---|---|---|
| Praesidium Validate (GateCheck engine) | Preflight verdict GO / RISKY / WILL FAIL with reasons, unsigned repair plan per signer. GO is **not** a guarantee. | `stellar-gatecheck@2.1.7` dependency; verdict aggregation `rust/src/verdict.rs` |
| Praesidium Execute (unsigned handoff) | Anti-duplicate reservation (Duplicate Guard, idempotency-key bound) + final gate `verifyBeforeSigning` (sequence freshness + reservation binding). Failure = DRAFT — DO NOT SIGN, reservations released. | `rust/src/guard.rs`, `rust/src/gate.rs`, `rust/src/pg_store.rs`; JS `reservePlan` + `verifyBeforeSigning` |
| Praesidium Recover (SettleBack engine) | Per-operation diagnosis, staged repair verification, unsigned recovery plan, one-to-one reconciliation of expected vs on-chain. | `rust/src/diagnosis.rs`, `rust/src/recovery.rs`; JS mirror `src/engines/recovery-verification.mjs` |
| Praesidium Verify | Receipt binding verdict, gate, recovery, reconciliation; SHA-256 integrity, replay registry. Settlement proven from the ledger, never from a bare hash. | `rust/src/receipt.rs`, `rust/src/settlement.rs`; JS `src/evidence-receipt.mjs`, `src/engines/settlement.mjs` |

Architecture rule a reviewer should test, not trust: the Rust kernel
(`rust/`, crate `aegis-kernel`) is the authoritative decision engine;
the JavaScript layer is Horizon/XDR transport (live reads, unsigned
XDR via the official Stellar JS SDK) and must not re-decide what the
kernel decides. The Rust core has zero mandatory external
dependencies; PostgreSQL is an optional feature (`postgres`) with
additional dependencies.

## 2. Threat model

### 2.1 Assets

1. **The payout itself** — funds must leave the sender exactly once,
   to the intended destination, for the intended amount and asset.
2. **The reservation record** — the anti-duplicate state. If it can
   be duplicated, lost, or forged, the exactly-once property is gone.
3. **The decision evidence** — verdict, gate result, diagnosis,
   recovery state, receipt. If evidence can be tampered with or
   replayed, an operator (or auditor) can be made to believe a
   payment settled, or is safe to reissue, when it is not.
4. **The signer's attention** — the human signer outside Praesidium is the
   last control. Praesidium must never present a stale, unverified, or
   ambiguous payment as ready to sign.

Praesidium holds **no keys and no custody**, so key theft from Praesidium is
out of scope by construction — a reviewer should verify that claim
by code inspection (see §7), not accept it.

### 2.2 Adversaries and failure sources

| # | Threat / failure | Example | Praesidium control under test |
|---|---|---|---|
| T1 | Duplicate submission by retry, double-click, queue redelivery, or two workers racing | Same payout submitted twice; recipient paid twice | Reservation bound to `(sender, idempotency_key)`; PostgreSQL `UNIQUE(sender, idempotency_key)`; concurrent races must yield exactly one winner |
| T2 | Stale state between preflight and signing | Trustline removed, balance drained, sequence consumed after a GO verdict | Final gate re-checks sequence freshness + reservation binding immediately before signing; missing sequence metadata fails closed (UNVERIFIED → DRAFT — DO NOT SIGN) |
| T3 | Uncertain outcome | Transaction submitted, response lost (timeout, Horizon error); operator cannot tell whether it settled | Diagnosis per operation; settlement proven only from ledger evidence (successful tx + exactly matching payment operation + bound operation index + exact memo); unknown classes escalate to manual review, never auto-reissue |
| T4 | Unsafe reissue after failure | Repair plan generated or submitted, then payout reissued before the repair actually took effect — second failure, or double-pay if the original had in fact settled | Staged recovery state machine; plan/submission proves nothing; reissue eligibility requires fresh trustline/balance/authorization evidence re-read from the ledger; unknown/stale fails closed; reissue is an explicit allowlist |
| T5 | Forged or replayed evidence | Bare tx hash presented as settlement proof; tampered receipt; same receipt/operation registered twice; two identical operations, first match claimed as proof | `mark_settled_verified` (atomic, row-locked, exact-match against the reservation); bare-hash helper is test-only; receipt canonical serialization + SHA-256 integrity + replay/conflict/duplicate-operation registry; ambiguous identical operations prove nothing (`Ambiguous`) without a bound index |
| T6 | Infrastructure failure mid-flight | PostgreSQL unreachable, connection killed, partition, rollback, reservation expiry | Fail-closed behaviour: no reservation, no signing handoff; partition heal must be blocked by the existing winner; expiration/rollback/reconnect semantics tested against real PostgreSQL |
| T7 | Malicious or buggy caller | Missing idempotency key, key reuse with different payout details, unknown failure class, malformed evidence | Missing-key similarity collapses to one winner; conflicting settlement evidence rejected; unknown classes = manual review; malformed/stale/unknown evidence fails closed |
| T8 | Transport lying or lagging | Horizon returns stale, partial, or error responses; evidence older than the caller's max-age | Evidence collector distinguishes exists / missing (404) / unknown (timeout/error); unknown is never treated as missing or as OK; freshness bounded by caller max-age |
| T9 | Compromised or careless operator | Operator signs despite DRAFT, reissues manually, supplies a wrong hash | Out of Praesidium's control by design (no custody); Praesidium's duty is to make the unsafe state unmissable (DRAFT — DO NOT SIGN) and the evidence tamper-evident. See §8. |

### 2.3 Out of scope

- Compromise of the operator's signing keys, wallet, or host. Praesidium
  has no keys to steal; it cannot protect keys it never sees.
- Stellar network consensus safety, Horizon correctness beyond
  freshness/unknown handling (T8), and Stellar SDK correctness.
- Fiat rails, KYC/AML, sanctions screening, accounting/tax treatment.
- Denial of service against the operator's own deployment, beyond
  fail-closed behaviour when dependencies are unreachable.
- Social engineering of the human signer.

## 3. Assumptions

A reviewer should challenge each of these; the design depends on
them.

1. **The human signer actually gates.** Praesidium's final gate only
   protects a signer who refuses to sign a DRAFT. If operators sign
   anyway, T2/T3 protections are void.
2. **Idempotency keys are stable per intended payout.** Exactly-once
   is per `(sender, idempotency_key)`. A caller that mints a fresh
   key on every retry defeats duplicate prevention — that is a
   caller bug Praesidium cannot detect. (Missing keys are collapsed by
   similarity as a partial mitigation, tested in CI.)
3. **One logical reservation store.** All workers that can submit a
   given payout must share the same PostgreSQL reservation store.
   Two independent stores = two winners. Multi-server production
   deployment of that store is **not proven** (see §8, §9).
4. **Ledger evidence is eventually readable.** Settlement verification
   assumes Horizon (or an equivalent source) will eventually return
   the transaction and its operations. Until then the outcome stays
   UNKNOWN and reissue stays blocked — safe, but not live.
5. **Clock sanity for freshness.** Evidence max-age checks assume
   the operator host clock is roughly correct.
6. **PostgreSQL transactional guarantees hold as configured** —
   unique constraint, row locks (`SELECT ... FOR UPDATE`), atomic
   commit. Replication/failover configuration can weaken this; see
   the async-replication data-loss window in §9.
7. **Amounts/assets are compared exactly** (including memo, including
   empty memo). Any future rounding/normalization change must
   re-prove the settlement matrix.

## 4. Environment

Reference environment (what CI runs; a reviewer on equivalent
versions should get equivalent results):

| Component | Version / notes |
|---|---|
| Node.js | `>=22.13.0` (`engines` in `package.json`); CI matrix: 22.13.0 and 24 |
| Rust | stable toolchain, edition 2021; CI adds `rustfmt` + `clippy` components |
| PostgreSQL | 17 (CI service container, real server) for the `postgres` feature tests |
| JS dependencies | `@stellar/stellar-sdk` 17.4.0, `stellar-gatecheck` 2.1.7 (pinned in `package.json` / `package-lock.json`) |
| Rust dependencies | none mandatory; optional `postgres` crate 0.19 (`default-features = false`) behind feature `postgres` |
| OS | CI: `ubuntu-latest`. No OS-specific code is claimed; other OSes are untested by us |
| Network | Unit/property/adversarial suites need **no network** and no Stellar account. Live `check`/`recover` CLI commands read Horizon and need network; they are not required for validation |

Record your actual versions (`node --version`, `cargo --version`,
`psql --version`) in any published report; version drift is the most
common cause of irreproducible results.

## 5. Exact reproduce commands

Run from a clean clone. Do not reuse an existing `node_modules/` or
`rust/target/` — a clean tree is part of the claim.

```bash
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium
git rev-parse HEAD            # record this; results are per-commit

# --- JavaScript suite (45 tests: unit, critical-fixes, security
#     acceptance, roadmap, final-hardening incl. fault injection,
#     replay, adversarial settlement/receipt) ---
npm install
npm test

# --- Rust kernel (39 tests: kernel 20, p0_regression 2, evidence_verifier 10,
#     final_hardening 7 incl. 1,000 deterministic property cases) ---
cargo test --manifest-path rust/Cargo.toml -- --nocapture
cargo run  --manifest-path rust/Cargo.toml -- demo

# --- Static checks CI also enforces ---
cargo fmt    --manifest-path rust/Cargo.toml --check
cargo clippy --manifest-path rust/Cargo.toml --all-targets --features postgres -- -D warnings
RUSTDOCFLAGS="-D warnings" cargo doc --manifest-path rust/Cargo.toml --no-deps --features postgres

# --- MCP surface (decision/read tools only; must list tools,
#     must not offer signing/submission) ---
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | node bin/aegis-mcp.mjs
```

PostgreSQL integration (6 tests) against **your own** PostgreSQL 17
server — using your server, not ours, is the point:

```bash
# disposable database; the tests create/drop their own tables
createdb aegis_review   # or use a container: postgres:17
AEGIS_PG_URL=postgres://postgres:<password>@localhost:5432/aegis_review \
  cargo test --manifest-path rust/Cargo.toml --features postgres -- --nocapture
```

Notes for the reviewer:

- In CI, a missing `AEGIS_PG_URL` is a **hard failure**, never a
  silent skip. Locally, if you run the `postgres` feature without
  `AEGIS_PG_URL`, treat any "passed" result as **not executed** and
  say so. Log lines `PG ... EXECUTED` (e.g. `PG RACE EXECUTED`,
  `PG PARTITION EXECUTED`) are the proof the integration tests
  actually ran; their absence means the evidence does not exist.
- The deterministic property tests use a reproducible seed: the same
  1,000 cases run every time. That is regression evidence, not
  coverage-guided fuzzing (see §6, §8). If you fuzz beyond it,
  publish seeds/corpus with any finding.
- Optional live reads (network, read-only, no keys):
  `node bin/aegis.mjs check <destination> <amount> [CODE:ISSUER]` and
  `node bin/aegis.mjs recover <txHash>`. Live results depend on
  ledger state and are **not** part of the pass/fail criteria below.

## 6. Expected results

At the commit this document ships with, a correct reproduction
shows:

| Check | Expected |
|---|---|
| `npm test` | 45 tests, 45 pass, 0 fail |
| `cargo test` (no features) | 29 pass: `kernel` 20, `p0_regression` 2, `final_hardening` 7 (incl. 1,000 deterministic property cases) |
| `cargo test --features postgres` with `AEGIS_PG_URL` | above + 6 PostgreSQL integration tests pass, with `PG ... EXECUTED` lines in `--nocapture` output |
| `cargo fmt --check`, `clippy -D warnings`, `cargo doc` with `RUSTDOCFLAGS=-D warnings` | clean, no output |
| MCP `tools/list` | decision/read tools only; no sign/submit tool |
| Cross-language receipt vector | identical fixture seals to the same SHA-256 digest in Rust (`rust/tests/final_hardening.rs`) and JS (`test/final-hardening.test.mjs`) |

Behavioural expectations a reviewer should probe beyond the suites
(each maps to a threat in §2.2):

- Same sender + idempotency key, submitted concurrently (8 and 20
  PostgreSQL clients in CI; try your own numbers): **exactly one**
  reservation winner, all others rejected. Different keys: all win.
- Final gate with missing sequence metadata: **BLOCK / UNVERIFIED**,
  DRAFT — DO NOT SIGN, reservation released. Never a pass.
- Settlement with a bare hash, wrong amount/destination/asset/memo,
  unsuccessful tx, or two identical operations with no bound index:
  **not proven** (`Ambiguous` where applicable). Same evidence
  re-presented: idempotent. Conflicting evidence: rejected,
  reservation stays reserved.
- Recovery: repair proposed or submitted but not verified against
  fresh ledger evidence → **not** reissue-eligible. Unknown failure
  class (e.g. bad-auth, not-authorized, ambiguous) → manual review,
  never reissue.
- Receipt: any field tampered → integrity check fails. Receipt
  replayed, or same operation under a new payment id → registry
  rejects. `PROPOSED` receipt never verifies as proven.
- PostgreSQL unreachable / connection killed mid-flight / partition:
  **fail closed** (no reservation, no signing handoff); after heal,
  the pre-existing winner still blocks duplicates.

Any deviation is a finding. Please report it with the commit,
command, and full output — including deviations you consider minor.

## 7. Evidence verification (don't trust, check)

1. **Claims map.** Every claim in [../CLAIMS.md](../CLAIMS.md) names
   its evidence file/test and its limit. Pick any row and trace it:
   claim → code → test → CI job. A claim you cannot trace is a
   documentation bug; report it.
2. **No-signing claim.** Search the product path for signing/key
   material (e.g. `grep -RInE 'sign|secret|Keypair' src bin rust/src`
   and read every hit in context). Expected: unsigned XDR handoff
   only; adapters (wallet/Soroban/x402/PSP/MCP) are descriptors and
   handoffs, never submission. Test fixtures may contain dummy
   values; product code must not handle real keys.
3. **Bare-hash settlement is test-only.** Confirm the production
   path is `mark_settled_verified` and the unverified helper is
   named/scoped test-only in Rust kernel, PostgreSQL store, and JS
   guard alike, and is unreachable from CLI/MCP/adapters.
4. **CI is the evidence, not the badge.** `.github/workflows/ci.yml`
   runs: JS suite on Node 22.13.0 + 24 with syntax lint
   (`node --check` over `src/`, `bin/`, `test/`), dependency audit
   (`npm audit` + `cargo audit`), a fuzz-regression job re-running
   the deterministic property/adversarial suites
   (`rust/tests/final_hardening.rs`, `test/final-hardening.test.mjs`,
   `test/critical-fixes.test.mjs`), rustfmt/clippy/rustdoc, and the
   PostgreSQL integration job against a real PostgreSQL 17 service.
   Open the actual run logs; check the `PG ... EXECUTED` lines
   exist. A green badge with skipped integration tests proves
   nothing.
5. **Receipt digest vector.** Recompute the cross-language fixture
   digest independently (canonical serialization is length-prefixed
   and deterministic; see `rust/src/receipt.rs` /
   `src/evidence-receipt.mjs`). If Rust and JS ever disagree, one of
   them is wrong — that disagreement is exactly what the vector
   exists to catch.
6. **Demo/evidence pages** (Demo60, evidence.html) are presentation,
   not proof. Anything they assert must also be in CLAIMS.md with a
   traceable test, or it does not count.

## 8. Limitations, failed/skipped, production risks

### 8.1 Known limitations (current, honest)

- **Pilot 0, independent reviewer 0, audit 0, traction 0.** The
  highest-impact gap is the missing pilot: no real operator, no real
  failed payout, no real signer behaviour observed.
- **Single-server simulation.** PostgreSQL evidence is multi-client
  against one real server. Not proven: production multi-server
  deployment, physical network partition, failover, database-server
  restart (reconnect persistence and backend termination *are*
  tested; server restart is not claimed).
- **Property tests ≠ fuzzing.** 1,000 deterministic seeded cases are
  regression evidence. There is no coverage-guided fuzzing campaign,
  no mutation testing, and no formal verification.
- **JS lint is syntax-only** (`node --check`); there is no ESLint
  rule set yet, deliberately — adding one is future work, not a
  claim.
- **Dependency audit is point-in-time.** `npm audit` / `cargo audit`
  in CI report known advisories at run time; a clean audit is not a
  supply-chain guarantee.
- **Horizon freshness bound.** Praesidium cannot prove evidence the
  transport did not fetch; freshness is bounded by the caller's
  max-age and Horizon's own lag.
- **Ambiguous identical rows** in reconciliation need a memo or
  idempotency key to disambiguate; without one, Praesidium escalates
  rather than guesses — correct, but operationally manual.
- **Not production-ready** until independently reviewed and piloted.
  Do not put real payout volume through Praesidium on the strength of
  this document.

### 8.2 Failed / skipped (what is *not* in the evidence)

- No test has been run by an independent party; all results above
  are operator-run (local + CI).
- Database-server restart, physical partition, and failover tests:
  **not run** (simulated connection interruption/partition only).
- Load/throughput testing: **not run.** No latency or TPS claim is
  made anywhere; reject any reading of this project that implies one.
- Mainnet value transfer end-to-end: **not run.** Praesidium never signs
  or submits, so there is no Praesidium-executed mainnet payment to cite.
- If you reproduce and any suite is skipped (especially PostgreSQL
  without `AEGIS_PG_URL`), record it as **skipped**, not passed.

### 8.3 Production risks if deployed anyway

| Risk | Consequence | Mitigation required before production |
|---|---|---|
| Async replication data-loss window (§9) | Reservation committed on primary, lost on failover → duplicate payout becomes possible | Synchronous replication for the reservation store, or accept and bound the window explicitly |
| Split reservation stores (assumption 3 violated) | Two winners, double-pay | Single logical store; deployment review |
| Caller mints fresh idempotency keys on retry (assumption 2) | Duplicate prevention silently void | Caller contract + key-stability tests in the integrating system |
| Signer signs DRAFTs (assumption 1) | Stale/ambiguous payments signed | Signer UX/training; ideally signing tooling that refuses DRAFT-marked XDR |
| Horizon lag/outage | Outcomes stuck UNKNOWN; reissue blocked (safe) but payouts stall | Independent Horizon/ledger source; operational runbook for UNKNOWN ageing |
| Reservation expiry vs slow signer | Reservation expires, second attempt reserves, both eventually signed | Expiry >> worst-case signing latency; expiry alerting; never reissue on expiry alone without ledger proof the original did not settle |
| Dependency compromise (Stellar SDK, GateCheck, `postgres` crate) | Wrong XDR, wrong verdict, wrong evidence | Pinned versions + audit in CI (present); reproducible builds and vendoring review (not present) |
| Clock skew | Freshness checks pass stale evidence or block fresh evidence | NTP discipline; conservative max-age |

## 9. Async replication data-loss window

This deserves its own section because it is the easiest way to
deploy Praesidium "correctly" and still double-pay.

The exactly-once property rests on the reservation row: once
`(sender, idempotency_key)` is committed, every duplicate attempt is
rejected by the unique constraint. That guarantee is only as durable
as the commit.

With **asynchronous replication** (the default in many managed
PostgreSQL setups), a commit acknowledged by the primary may not yet
exist on the replica. If the primary then fails and the replica is
promoted, that reservation row can simply be **gone** — the
data-loss window is the replication lag at the moment of failure,
typically milliseconds to seconds, unbounded under load or network
trouble. Inside that window:

1. Worker A reserves payout P (commit acked by primary), gate passes,
   signer signs, payment settles on-chain.
2. Primary dies before replicating the reservation (and possibly the
   settlement record).
3. Replica promoted without P's reservation. A retry/queue
   redelivery of P now finds no reservation, reserves cleanly,
   passes the gate, and the signer — seeing a legitimate-looking
   ready payment — signs again. **Recipient paid twice**, and every
   individual Praesidium check behaved as designed.

The same window applies in reverse to settlement records: a lost
"settled" record makes a settled payout look unsettled, inviting a
reissue that ledger verification should then block — *if* the
operator re-verifies against the ledger before reissuing, which the
staged recovery flow requires. Ledger verification is the backstop
for lost settlement state; there is **no equivalent backstop for a
lost reservation**, because a duplicate that has not happened yet
leaves no ledger trace.

Therefore, for any production deployment:

- Use **synchronous replication** (or a single primary with no
  automatic failover) for the reservation store, so an acknowledged
  reservation survives failover; **or**
- explicitly accept the window, bound it (monitor replication lag,
  halt signing handoffs when lag exceeds a threshold), and reconcile
  against the ledger before any post-failover reissue; **and**
- after any failover, treat all payouts reserved-but-not-verified-
  settled inside the window as UNKNOWN: verify each against the
  ledger before allowing reissue. Never bulk-release reservations
  after a failover.

None of this is proven by the current test evidence: CI runs one
PostgreSQL server, no replica, no failover. A reviewer with a
two-node setup who can demonstrate (or refute) the window above
would be producing genuinely new evidence — please publish it.

## 10. How to report

Publish, anywhere public and linkable:

1. Commit hash, environment versions (§4), exact commands (§5).
2. Full outputs, including failures and skips — labelled as such.
3. Which §6 expectations held, which did not, and any additional
   attacks you tried (especially §2.2 T1–T8 and §9).
4. Your verdict in your own words. "Reproduced, claims hold within
   stated limits" and "could not reproduce X" are both successful
   validations of this package's purpose.

Until such a report exists, the correct summary of Stellar Praesidium
remains: **operator-verified, pilot 0, no independent reviewer, no
audit, single-server simulation — promising, unproven.**

## TOP5 verification addendum
`node bin/aegis-verify.mjs docs/TESTNET-EVIDENCE.json` (exit 0, head
published in file); open verify.html and tamper one character (must
fail); re-check each testnet hash on Horizon/stellar.expert;
`node --test test/top5-assurance.test.mjs test/top5-adversarial.test.mjs
test/top5-parity.test.mjs`; Rust parity `cargo test --test top5_parity`.
No independent reviewer has done this yet.

## Fase 6–11 addendum (24 Dec 2026)
- Parity: `node scripts/generate-parity-vectors.mjs --check`,
  `node --test test/parity-vectors.test.mjs`,
  `cargo test --manifest-path rust/Cargo.toml --test parity_vectors`
  — identical 2,000 vectors; any disagreement is a finding.
- Verifier: `node bin/aegis-verify.mjs docs/sample-evidence-bundle.json
  --network testnet` (VERIFIED), tamper one character (INVALID),
  truncate with `--expected-count 3` (INCOMPLETE), wrong
  `--network public` (INVALID). Portal `verify.html` must agree.
- Testnet: check every hash in `docs/TESTNET-EVIDENCE-10.json` on
  Horizon/stellar.expert; every `settlementProven` scenario must
  carry non-null `binding.reservationId` + `evidenceDigest`.
  Real/simulation/fault-injection labels are per scenario; an
  internal receipt is not proof of payment.
- Dashboard: serve repo root, run simulator — outcomes must be
  computed by `src/assurance.mjs` in-browser (view source: module
  imports, no outcome table).
- Still true: no independent reviewer has done any of this yet.

## Multi-server simulation + pilot kit (25 Dec 2026)

- `scripts/multiserver-sim.sh` (CI job `multiserver-sim`): PostgreSQL
  primary + streaming-replication standby in two containers on one
  runner; reservation survives primary kill + standby promotion and
  still blocks duplicates, with `synchronous_commit=remote_apply`.
  **Simulation on one host — not physical multi-host production
  proof.** Async replication loss window: a locally-acknowledged
  commit can be lost if the primary dies before standby apply;
  window = replication lag at kill time, unbounded under partition.
  A lost reservation can allow a duplicate after failover; production
  mitigation is synchronous commit, trading latency/availability.
- Pilot kit: `npm run pilot` (docs/PILOT-KIT.md). Pilot count: 0.
