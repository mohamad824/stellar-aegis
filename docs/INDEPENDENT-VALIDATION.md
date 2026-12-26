# Independent validation — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: aa3185b
timestamp: 2026-12-25T20:40:00Z
reproduction: npm ci && npm run judge:path && npm test (full: npm run validate)
result: JS 600 pass / 0 fail / 31 skipped locally; judge:path 4/4 PASS; no independent reproduction published yet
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
- PostgreSQL evidence now includes a **physical two-VM chaos run**
  (two separate GitHub Actions runner VMs, run 51739053477, verdict
  16/16, standby 63/63, duplicate=0, lostAcked=0/18,
  lostSyncAcked=0/10; 3 partition cycles both ways, fencing epoch
  1→2, primary
  SIGKILL, promote, split-brain fencing). GitHub does **not**
  guarantee chassis/AZ anti-affinity, and this is **not** a production
  multi-server deployment claim.
- Praesidium never signs, never submits, holds no keys and no custody.
  "Praesidium Execute" is an unsigned handoff to the operator's human
  signer outside Praesidium.

If you run this package, please publish the result — pass or fail —
with the exact commit, commands, and outputs. That publication is the
independent validation this project does not yet have. A failed
reproduction is as valuable as a passing one; do not silently fix
things and report a pass.

## Reviewer package — start here (one command)

Independent reviewer remains **0**: this package is ready for an
independent party, and nothing here claims one has run it. A
standalone cross-language package also lives in
[`independent-validation/`](../independent-validation/README.md):
a pure-Python verifier (standard library only, no main-code imports)
plus 11 adversarial suites (88 checks) and seed-generated blind
cases, run from a clean clone with
`cd independent-validation && ./reproduce.sh`. From a
clean clone, the one command for the full package is:

```bash
git clone https://github.com/mohamad824/stellar-praesidium && cd stellar-praesidium && npm ci && AEGIS_REVIEWER="<your name/handle>" npm run validate
```

Expected output: `PASS` for judge:path (4/4 PASS), JS suite
(600 pass / 0 fail / 31 skipped without a PostgreSQL server), Rust
kernel (62 pass / 0 fail), evidence verifier, and demo; exit 0;
`validation-report.json` written with the exact commit. Then fill
in [REVIEWER-RESULT-TEMPLATE.md](REVIEWER-RESULT-TEMPLATE.md) and
follow its publication checklist — publish pass or fail with the
exact commands, unedited outputs, and `validation-report.json`.
Sections 5–6 below are the expanded form of the same package.

Companion documents: [VALIDATION.md](VALIDATION.md) (short reviewer
checklist), [FINAL-HARDENING.md](FINAL-HARDENING.md) (operator-run
hardening evidence), [ADVERSARIAL-VALIDATION.md](ADVERSARIAL-VALIDATION.md)
(operator-run adversarial scenarios), [../CLAIMS.md](../CLAIMS.md)
(every claim mapped to evidence and its limit),
[../SECURITY.md](../SECURITY.md), [../ARCHITECTURE.md](../ARCHITECTURE.md),
[../THREAT-MODEL.md](../THREAT-MODEL.md),
[../TEST-RESULTS.md](../TEST-RESULTS.md) (latest operator-run results
at the current revision: JS **600 pass / 0 fail / 31 skipped** locally —
PostgreSQL suites skip without a server and run in CI — Rust 62/62,
PostgreSQL JS 28/28 + Rust 15/15 against a real server, parity
10,000 shared vectors plus a 100,000-vector differential run with
zero mismatches; historical `f6191f9`: JS 123, Rust 57),
and the machine-readable report
[INDEPENDENT-VALIDATION.json](INDEPENDENT-VALIDATION.json) (schema,
controls, states, test counts, reproduce commands, limitations).
Signing security: the final gate binds XDR bytes to the validated
plan under a pinned network and issues a one-time signing
authorization (unsigned authorization is in-process only; file-backed signed authorization in the durable signing authorization registry, pinned
authorizer key, consumable exactly once cross-process on one
host/shared filesystem, not multi-host; a serialized token alone
never authorizes signing); tamper, forged/serialized verdicts and duplicate
signing are refused (`src/signing-gate.mjs`,
`test/signing-and-recovery-states.test.mjs`). Submission states are
explicit (NOT_SUBMITTED/SUBMITTED/PENDING/CONFIRMED/FAILED/UNKNOWN);
uncertain is never confirmed (`src/engines/submission-state.mjs`,
`rust/src/submission.rs`).

**Security boundary — read this before trusting the gate.** The
unsigned authorization is **in-process only**: it binds one
validated envelope inside the process that ran the gate. A file-backed signed authorization registered in the durable signing authorization
registry (pinned authorizer key, nonce + expiry) may be consumed
exactly once cross-process on one host/shared filesystem, not
multi-host; a serialized token alone never authorizes signing. The
file signing-burn registry extends duplicate-signing refusal
cross-process on one host/shared filesystem — one host only, not
multi-host; the PostgreSQL burn registry is shared across hosts
using the same PostgreSQL database (form C), not proof of
production HA. The human operator and
their signer live **outside Praesidium** and are not controlled by
this application: an operator who signs a DRAFT, signs out-of-band,
or reissues manually bypasses every control here. Praesidium's duty
is to make the unsafe state unmissable and the evidence
tamper-evident — it cannot prevent out-of-band signing (no custody,
by design). On-chain sequence consumption is the only backstop.

**Signing authorization forms (A/B/C, verified against
`src/signing-gate.mjs` + `src/shared-registry.mjs` +
`src/stores/postgres-registries.mjs`):** A. In-memory unsigned
authorization — object identity, in-process only, never serialized.
B. File-backed durable authorization — signed (pinned authorizer
key, nonce + expiry), registered in the durable signing
authorization registry, consumed exactly once cross-process on one
host/shared filesystem, not multi-host. C. PostgreSQL-backed signed
authorization — the same signed record in PostgreSQL
(`PostgresSecurityRegistries.signingAuthorizations`,
`consumeSigningAuthorizationAsync`), consumed exactly once across
hosts sharing one PostgreSQL database; expiry, revocation and
replay are refused, a database outage fails closed with no
in-memory fallback, and one PostgreSQL server (or an operator-run
HA pair) is the arbiter — not production HA proof. A serialized
token alone never authorizes signing in any form. The
duplicate-signing burn follows the same split: file burn registry
on one host/shared filesystem (not multi-host), PostgreSQL burn
registry shared
across hosts sharing one PostgreSQL database.

---

## What landed since the previous revision (P0/P1/P2, 25 Dec 2026)

Operator-run, test-covered, labelled honestly — none of this is a
pilot, an audit, or production traffic. JS suite grew 308 → 336
(P0 +10, P1 +15, P2 +3 regression tests).

- **P0 Authenticated:** Signed Proof Certificate (Ed25519, pinned
  issuer, unsigned issuance refused — the old digest-only certificate
  was forgeable by recomputing the digest); Authenticated Approval &
  Policy (signed, bound to transaction fingerprint + policy digest,
  expiring, replay-checked across restarts); Persistent Recovery
  Autopilot (atomic hash-chained state, UNKNOWN resumes without a
  reissue path, tamper fails closed). `test/p0-authenticated.test.mjs`,
  [P0-AUTHENTICATED-20261225.md](P0-AUTHENTICATED-20261225.md).
- **P1:** Dual-Horizon corroboration (≥2 independent origins must
  agree exactly; disagreement = UNKNOWN/UNVERIFIED, no single-source
  fallback); shared cross-process signing-burn registry (lockfile,
  fail-closed); REST tenant isolation with per-tenant rate limit
  (429 labelled); Idempotency-Key enforcement on `POST /v1/reserve`
  (replay returns the same result, different payload = 409).
  `test/p1-dual-shared-tenant-idempotency.test.mjs`,
  [P1-DUAL-SHARED-TENANT-IDEMPOTENCY-20261225.md](P1-DUAL-SHARED-TENANT-IDEMPOTENCY-20261225.md).
- **P2:** Critical-path benchmark, one command
  (`npm run bench -- --write`, p50/p95/p99 + throughput, environment
  recorded; operator-run synthetic fixtures, not a production SLO)
  and the 60-second judge demo flow (Validate → Execute duplicate
  rejected → Recover UNKNOWN → Verify) on the demo page and in
  `npm run judge:path`. [P2-BENCHMARK-DEMO-20261225.md](P2-BENCHMARK-DEMO-20261225.md).
- **Physical multi-host chaos:** two separate GitHub Actions runner
  VMs (different boot_id and egress IP), PostgreSQL primary/standby
  over cloudflared tunnels, partition both ways, primary SIGKILL +
  promote, split-brain fencing — run
  [51739053477](https://github.com/mohamad824/stellar-praesidium/actions/runs/51739053477),
  verdict 16/16, standby 63/63, duplicate=0, lostAcked=0/18,
  lostSyncAcked=0/10 (strengthened over run 51722520659, 13/13).
  **Limit:** GitHub does not
  guarantee chassis/AZ anti-affinity; this proves the invariants
  across two VMs, not a production deployment.
- **Operator key rotation/revocation registry**
  (`src/operator-key-registry.mjs`, +8 regression tests, JS
  336 → 344): append-only hash-chained event log signed by a pinned
  registry admin key, covering Signed Proof Certificate issuers
  (Ed25519 hex) and Evidence Registry authorizers (Stellar G...
  address). Registration/rotation require proof of possession by
  the new key; rotation keeps pre-rotation documents valid and
  refuses post-rotation use of the old key; revocation refuses
  documents from the compromise window (fully retroactive when the
  window is unknown); tampered/unpinned registries fail closed.
  `verifyCertificateWithKeyRegistry` and `verifyAuthorizerAnchor`
  are the verifier entry points. Limits: document timestamps are
  issuer-asserted (a compromised key can backdate into its trusted
  window — revocation bounds exposure, it does not erase it), the
  registry admin key is the root of trust and needs cold custody,
  and the registry does not itself call the on-chain
  `rotate_authorizer` — record that contract call here in the same
  ceremony; operator-run ceremony drill with ephemeral keys run
  25 Dec 2026 (19/19, testnet-anchored;
  docs/KEY-ROTATION-CEREMONY-20261225.md) — mechanism +
  drill, not a production ceremony, operator-run.

Residual limits, stated plainly: file burn registry is one host/shared
filesystem, not multi-host; PostgreSQL burn registry is shared
across hosts sharing one PostgreSQL database, not production HA proof; unsigned authorization is in-process
only, file-backed signed authorization requires a durable signing authorization
registry (pinned authorizer key; file form one host/shared
filesystem, not multi-host; PostgreSQL form shared across hosts
using the same PostgreSQL database, not proof of production HA),
and a serialized token alone never authorizes signing;
dual-Horizon corroborates the indexer view, not consensus, its
tests use mock sources, live dual-source run recorded operator-run
(docs/DUAL-HORIZON-LIVE-20261225.md);
benchmark fixtures are synthetic; pilot/reviewer/traction remain 0.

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

Start with the judge path exactly as README.md does (Node ≥ 22.13
only — no PostgreSQL, no Rust, no keys; nothing signed or submitted),
then run the full suites:

```bash
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium
git rev-parse HEAD            # record this; results are per-commit
npm ci                        # once, after clone (JS dependencies only)
npm run judge:path            # 4 stages; exit 0 only if 4/4 PASS
npm run judge                 # 60-second path; 8 PASS + 1 UNVERIFIED anchor

# --- JavaScript suite (600 pass / 0 fail / 31 skipped locally; the PostgreSQL suites among the 31 skipped skip without a server and
#     run in CI — a local skip is not a pass, see notes below) ---
npm test

# --- Rust kernel (62/62 at last full run; incl. parity vectors and
#     deterministic property cases) ---
cargo test --manifest-path rust/Cargo.toml -- --nocapture
cargo run  --manifest-path rust/Cargo.toml -- demo

# --- Static checks CI also enforces ---
cargo fmt    --manifest-path rust/Cargo.toml --check
cargo clippy --manifest-path rust/Cargo.toml --all-targets --features postgres -- -D warnings
RUSTDOCFLAGS="-D warnings" cargo doc --manifest-path rust/Cargo.toml --no-deps --features postgres

# --- MCP surface (decision/read tools only; must list tools,
#     must not offer signing/submission) ---
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | node bin/praesidium-mcp.mjs
```

PostgreSQL integration (JS 28/28 + Rust 15/15 in CI) against **your own** PostgreSQL 17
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
  `node bin/praesidium.mjs check <destination> <amount> [CODE:ISSUER]` and
  `node bin/praesidium.mjs recover <txHash>`. Live results depend on
  ledger state and are **not** part of the pass/fail criteria below.

## 6. Expected results

At the commit this document ships with, a correct reproduction
shows:

| Check | Expected |
|---|---|
| `npm run judge:path` | 4/4 PASS, exit 0 (offline, local simulation labelled) |
| `npm test` | 569 pass, 0 fail, 31 skipped locally (PostgreSQL suites skip without a server; they run in CI) |
| `cargo test` (no features) | 62 pass, 0 fail (incl. parity marker `PARITY VECTORS EXECUTED: 10000 cases`) |
| `cargo test --features postgres` with `AEGIS_PG_URL` | above + PostgreSQL integration tests pass (Rust 15/15, JS 28/28 in CI), with `PG ... EXECUTED` lines in `--nocapture` output |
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
- **Two-VM chaos, not production multi-host.** The physical run
  (51739053477, verdict 16/16) proves duplicate/lost-acked
  invariants across two
  separate runner VMs under partition/crash/fencing. GitHub does not
  guarantee chassis/AZ anti-affinity, promotion was manual, and no
  production deployment (Patroni/STONITH, managed failover) is
  claimed or proven.
- **Fuzzing is bounded.** Deterministic property cases, bounded
  JS/Rust fuzz suites, and a time-boxed cargo-fuzz campaign
  (622,315 runs, no crash) are regression evidence, not exhaustive
  coverage; mutation testing is 18/18 killed on the targeted set.
  No formal verification.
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
- Production failover with anti-affinity guarantees, managed
  database restart, and split-brain under a real network (not
  tunnels): **not run.**
- Benchmarks are operator-run synthetic fixtures on one VM
  (`npm run bench`), not a production SLO or TPS claim.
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

The async window itself is not demonstrated by the current test
evidence: CI races run on one PostgreSQL server, the multi-server
simulation uses `synchronous_commit=remote_apply`, and the
physical two-VM chaos run (51739053477) promoted a standby after
partition/SIGKILL without measuring an async-replication loss
window on an operator's own hosts. A reviewer with a two-node
async setup who can demonstrate (or refute) the window above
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

Publication checklist (also in
[REVIEWER-RESULT-TEMPLATE.md](REVIEWER-RESULT-TEMPLATE.md), which is
the fill-in form for exactly this):

- [ ] Name/handle, date, and relationship to the author disclosed
      (including any payment, either way)
- [ ] Exact commit, environment versions, exact commands
- [ ] Unedited full outputs, failures and skips labelled as such
- [ ] `validation-report.json` from `npm run validate` attached/linked
- [ ] §6 expectations marked held / not held, deviations quoted
- [ ] Additional attacks tried and their outcomes
- [ ] Verdict in your own words; link sent to the repository

Until such a report exists, the correct summary of Stellar Praesidium
remains: **operator-verified, pilot 0, no independent reviewer, no
audit, two-VM chaos proven but no production deployment —
promising, unproven.**

## TOP5 verification addendum
`node bin/praesidium-verify.mjs docs/TESTNET-EVIDENCE.json` (UNANCHORED,
exit 3, without an externally pinned `--expected-head`; VERIFIED
only against a head pinned outside the document); open verify.html and tamper one character (must
fail); re-check each testnet hash on Horizon/stellar.expert;
`node --test test/top5-assurance.test.mjs test/top5-adversarial.test.mjs
test/top5-parity.test.mjs`; Rust parity `cargo test --test top5_parity`.
No independent reviewer has done this yet.

## Fase 6–11 addendum (24 Dec 2026)
- Parity: `node scripts/generate-parity-vectors.mjs --check`,
  `node --test test/parity-vectors.test.mjs`,
  `cargo test --manifest-path rust/Cargo.toml --test parity_vectors`
  — identical 10,000 vectors (plus a 100,000-vector differential
  run, zero mismatches); any disagreement is a finding.
- Verifier: `node bin/praesidium-verify.mjs docs/sample-evidence-bundle.json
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

## 11. One-command reproduction; publish pass, fail, or disagreement

Independent reviewer remains **0**: no one outside the author has
published a reproduction yet, and nothing in this section claims
otherwise. The mechanism below exists so that can change, in public,
either way.

One command from a clean clone (offline, Python standard library
only, no install, no secret):

```bash
./verify.sh
# equivalently:
npm run reproduce:one
```

The full package is `npm ci && npm run validate` (judge:path, JS
suite, Rust kernel; expected outputs in the reviewer-package section
above). Publish your result — **pass or fail** — with the exact
commit, verbatim commands, and unedited output:

- **Reproduction (pass or fail):** open an issue with the
  **Independent validation report** template
  (`.github/ISSUE_TEMPLATE/validation-report.yml`), or publish
  anywhere public and linkable and send the link to the repository.
  Attach/link `validation-report.json` from `npm run validate` when
  you ran the full package.
- **Disagreement with a claim:** open an issue with the
  **Validation disagreement** template
  (`.github/ISSUE_TEMPLATE/validation-disagreement.yml`): the exact
  commit, the claim quoted verbatim (file/section), your evidence,
  and your reproduction commands with unedited output. A disagreement
  backed by evidence is a successful validation outcome — it is how a
  wrong claim gets corrected in the open, and it counts exactly as
  much as a passing reproduction.
- **Independence:** state your relationship to the author and any
  payment either way. Authors cannot count as reviewers; a result
  published by the author stays operator-run, however it is labelled.

Until such a report exists from someone else, the honest summary
stands: **operator-verified, pilot 0, independent reviewer 0, no
audit, not production-ready.**
