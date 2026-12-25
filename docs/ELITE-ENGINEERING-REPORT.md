# Elite Engineering Report — Stellar Praesidium

<!-- docs-consistency: v1
status: historical
commit: b3be64f
timestamp: 2026-12-25
reproduction: npm test
result: implemented items and verification recorded in body (base b3be64f)
validation: operator-run
historical-reason: dated report (2026-12-25); kept as evidence, superseded by later reports where applicable
-->

**Payment Assurance Infrastructure. Secure Every Payment. Recover Every
Failure.** GateCheck + SettleBack = Stellar Praesidium.

- **Date / base:** 25 Dec 2026, HEAD `b3be64f` (working tree as read).
- **Type:** operator-run engineering audit. **Not** an independent security
  audit, not independent validation. Customer pilot **0**, independent
  reviewer **0**, traction **0**, no mainnet value moved, not
  production-ready. Every status below distinguishes *re-run in this
  audit*, *documented operator evidence*, and *not proven*.
- **Companions:** [INTERFACES.md](INTERFACES.md) (versioned interface
  inventory, Rust-first), [../CLAIMS.md](../CLAIMS.md),
  [../THREAT-MODEL.md](../THREAT-MODEL.md),
  [../SECURITY-GAP-ANALYSIS.md](../SECURITY-GAP-ANALYSIS.md),
  [../ARCHITECTURE-REVIEW.md](../ARCHITECTURE-REVIEW.md),
  [../TEST-RESULTS.md](../TEST-RESULTS.md).

## 1. Verdict in one paragraph

Praesidium is an unusually evidence-dense, fail-closed payment-assurance loop
(Validate → Execute as unsigned handoff → Recover → Verify) whose core
invariants — no custody/keys/signing/submission, duplicate reservation
before signing, XDR-to-plan binding at a final gate, UNKNOWN never
reissued, settlement only on bound ledger-operation proof, tamper-evident
evidence — are implemented twice (Rust kernel authoritative, JS
Horizon/XDR transport + mirrors) and held together by 2,000 parity
vectors. The audit found **no SQL injection and no hardcoded production
secret**, and no new break of the tested core invariants. What blocks an
"elite / production" claim is not the core loop; it is the edges:
reference-grade REST exposure defaults, unauthenticated
policy/approval/certificate values, JS-only signature-layer decisions
(firewall/autopilot/certificate) outside Rust parity, float amount
handling in several JS paths, in-process-only signing authorization,
single-Horizon trust, and — decisively — zero external validation. Fix
order is in §3; nothing below should be read as a production endorsement.

## 2. Scope and method

Read: `src/` (~4,900 lines incl. engines/stores), `rust/src/` (~5,500
lines, 12 modules), `contracts/aegis-anchor/`, `bin/`, `types/aegis.d.ts`,
`ts/example.ts`, CI workflows, and the claims/threat/gap/test-result
documents. Grep-driven review for SQL construction, authentication,
secret handling, `eval`/shell/HTML sinks, float money math, and version
strings (§6). Re-run in this audit: `npm test`, `cargo test
--manifest-path rust/Cargo.toml`, `npm run typecheck` (§8). Not re-run:
PostgreSQL suites (no `AEGIS_PG_URL` here; they skip locally by design),
Soroban contract tests, Python verifier, benchmarks, live testnet reads,
current-HEAD CI. Those are reported as documented evidence only.

## 3. Prioritized audit findings

Severity is for a future production-money deployment, not for the
current testnet/demo stage. "New" = surfaced or sharpened by this audit's
grep/read pass; known gaps cross-reference SECURITY-GAP-ANALYSIS.md.

### P0 — block any production-money or hosted claim

| # | Finding | Evidence | Required fix |
|---|---|---|---|
| P0-1 | **REST server binds all interfaces with optional auth.** `server.listen(port)` has no host argument, so Node binds `::`/all interfaces while the log line says `http://localhost:<port>`. `AEGIS_API_KEY` unset ⇒ `apiKey: null` ⇒ every route except `/health` is unauthenticated, including state-changing `POST /v1/reserve` against the server's in-memory guard. No TLS, no rate limiting (documented), bearer compared with `!==` (not constant-time). | `bin/aegis.mjs` (`rest` command), `src/rest.mjs` `createRestHandler`/`createAegisServer` | Default bind `127.0.0.1`; require explicit `--host`/env to expose; refuse to start exposed without an API key; constant-time compare (`crypto.timingSafeEqual` on digests); rate limit + gateway guidance enforced in code, not only prose. |
| P0-2 | **Unauthenticated control values presented as controls.** Firewall approvals are bare strings counted via `new Set(approvals).size`; policy objects have no signature/version/provenance; recovery `operatorAuthorized`/`explicitAuthorization`/`authorizationId` and guard `reservedBy`/`confirmedBy` are caller-asserted strings/booleans. Inside one trusted process this is policy input; between distrusting parties it is forgeable. (Known G2.) | `src/top5.mjs` `evaluateFirewall`; `src/engines/recovery-verification.mjs`; `rust/src/recovery.rs`; `src/engines/guard.mjs` | Signed, versioned policy documents; approval records bound to authenticated identities and to the envelope/plan digest; label current form "caller-asserted" everywhere it is surfaced. |
| P0-3 | **Certificate/receipt are digest seals, not signatures.** Anyone can mint a well-formed Proof-of-Payment Certificate (`v:1`, SHA-256 over canonical JSON) or reseal a fabricated `VERIFIED` receipt; verification proves internal consistency, not authorship or settlement. Naming runs ahead of cryptography. (Known G1/G10.) | `src/top5.mjs` `issueCertificate`/`verifyCertificate`; `src/evidence-receipt.mjs`; `src/verifier.mjs` disclaimer | Issuer signature with key outside Praesidium (verify inside) + externally anchored head (Soroban anchor exists on testnet); until then rename/label "decision certificate — unsigned" on every surface. |
| P0-4 | **Zero external validation.** Pilot 0, reviewer 0, audit none. All green numbers are operator-run. This outranks every code item for credibility. (Known G13.) | CLAIMS.md, TEST-RESULTS.md, docs/INDEPENDENT-VALIDATION.md | One independent reproduction published pass-or-fail; one real pilot on live payouts. No new surface area before this. |

### P1 — fix before multi-process / multi-operator use

| # | Finding | Evidence | Required fix |
|---|---|---|---|
| P1-1 | **Signing authorization + duplicate-signing burn are in-process only.** WeakMap identity + per-process `consumedEnvelopes` set; a second process, restart, or out-of-band signer bypasses by construction. Correct for a library, insufficient as a system guarantee. REST `/v1/gate` even serializes the authorization object into JSON — a copy that by design cannot authorize anything, which invites integrator confusion. | `src/signing-gate.mjs`; `src/rest.mjs` gate route; THREAT-MODEL T3/T4 | Shared burn registry (PostgreSQL) keyed by `(network, xdrHash)` for multi-process operators; strip `authorization` from REST responses (return digest + `consumableInProcessOnly` note); document library-scope guarantee at the API boundary. |
| P1-2 | **Signature layer is JS-first, outside Rust parity.** Firewall, Recovery Autopilot, certificate, threat detection live in `src/top5.mjs` (~630 lines); Rust parity covers shared constants/tables, not these decisions. "Rust is authoritative" is true for the core loop, aspirational here — and the blind-validation round already proved JS/Rust drift is a real failure mode (JS verifier weaker than Rust, since fixed). | `src/top5.mjs`; `rust/tests/top5_parity.rs`; docs/BLIND-VALIDATION-20261225.md | Move decisions into the kernel or explicitly scope them as JS-layer policy; extend parity vectors to firewall/autopilot/certificate verdicts either way. |
| P1-3 | **Recovery Autopilot is weaker than the submission-state machine.** `lookup` returning `successful` ⇒ `CONFIRMED`/`SETTLE_VERIFIED` with **no payout-operation proof** (sender/destination/asset/amount/memo/index), cases in an in-memory `Map` (restart loses UNKNOWN tracking), and `deadlineMs` is recorded but never enforced in `reconcile`. This contradicts the product's own settlement definition (§4). | `src/top5.mjs` `RecoveryAutopilot`; contrast `src/engines/submission-state.mjs`, `src/engines/settlement.mjs` | Route autopilot through `classifySubmission` + `verifySettlement`; persist cases via the PostgreSQL recovery repository; enforce deadline ⇒ escalate, never auto-reissue. |
| P1-4 | **Float money math in JS paths.** Settlement proof correctly uses BigInt stroops, but `payoutDigest` and reservation/plan matching use `Number(amount).toFixed(7)`, the simulator and Horizon balance snapshots use `Number(...)`, planner claimable totals use `Math.round(Number(o.amount) * 1e7)`, and firewall/inspector amount checks compare `Number`s. Above 2^53 stroops (≈900M XLM) distinct amounts can collapse; near-boundary amounts can mis-round. Parity vectors now cap at the int64 ceiling, but the digest/matching paths are not stroop-exact. | `src/engines/guard.mjs`, `src/engines/planner.mjs`, `src/engines/simulator.mjs`, `src/horizon.mjs`, `src/top5.mjs`, `src/batch.mjs` | Stroop-exact BigInt parsing/comparison everywhere an amount affects identity, matching, limits, or simulation; add >2^53-stroop parity/adversarial vectors. |
| P1-5 | **Single Horizon view trusted; URL path interpolation unencoded.** Sequence freshness, diagnosis, and settlement proof read one Horizon. `fetchTx`/`fetchAccount` interpolate `hash`/`account` into the URL without validation/`encodeURIComponent` and `fetchTx` has no timeout; `fetchAccount` collapses 404 and network error to `null`, and `fetchAccountStates` then reports `exists:false` — the exact exists/missing/unknown conflation `fetchAccountEvidence` was built to avoid. (Settlement fetch in `src/engines/settlement.mjs` is the good pattern: hash regex, timeout, origin-pinned pagination, completeness check.) | `src/horizon.mjs`; THREAT-MODEL T13 | Validate hash/account shape before interpolation; timeouts on all reads; propagate unknown distinctly in every helper; optional dual-Horizon mode with disagreement ⇒ UNKNOWN. |
| P1-6 | **Settlement proof covers `payment` operations only.** Diagnosis treats path-payment and create-account as payout-relevant families, but `verifySettlement` matches only `op.type === 'payment'`. A path-payment or create-account payout can therefore never reach proven settlement through this path — it stays UNKNOWN/unproven (safe, but a functional ceiling that must be explicit in the exactly-once claim). | `src/engines/settlement.mjs`; `src/engines/root-cause.mjs` `PAYOUT_FAMILIES`; `rust/src/settlement.rs` | Either extend proof to path-payment/create-account operation shapes with bound index, or scope the claim: "exactly-once proven for classic payment operations". |

### P2 — harden before scale

| # | Finding | Evidence | Fix |
|---|---|---|---|
| P2-1 | Async-replication failover can lose a committed reservation; exactly-once window = replication lag. Multi-host/partition/failover are simulated (single server / two containers, one runner), not proven. | docs/INDEPENDENT-VALIDATION.md §9; CI `multiserver-sim`; THREAT-MODEL T1/T11 | Synchronous-commit guidance + explicit RPO per deployment; physical multi-host test before claiming it. |
| P2-2 | Fresh idempotency key per retry defeats duplicate identity; keyless similarity hold is a partial mitigation and keyed similar payouts reserve freely (by design: distinct key = distinct payment). Reservation TTL (default 24h) expiry or explicit release re-opens the key — correct only if the original provably never landed. | `src/engines/guard.mjs`; THREAT-MODEL T1 | Require stable keys at API boundaries (PSP adapter already does); warn loudly on keyless reserve; release/expiry only from proven-FAILED/NOT_SUBMITTED states. |
| P2-3 | Store sprawl: memory/file/SQLite/PostgreSQL backends multiply the proof burden; only PostgreSQL carries the cross-host transactional guarantee. SQLite-over-shared-file and file store must never be mistaken for shared-state deployments. | `src/engines/guard.mjs`, `src/stores/*` | Deprecate file/SQLite beyond local dev in docs **and** runtime warnings. |
| P2-4 | MCP handler echoes exception messages (`String(e?.message || e)`) where REST deliberately returns generic errors; MCP has no auth (acceptable for local stdio, must stay that way). Secret screening differs by surface: MCP regex catches embedded `S…` seeds, REST/SDK `assertNoSecret` only exact trimmed strings, so a seed embedded in a longer string passes REST screening (it still cannot be used — no signing path — but the refusal claim is surface-dependent). | `src/integrations.mjs`; `src/rest.mjs`; `src/validate.mjs` | Generic MCP errors; one shared secret-screening rule (embedded match) on all surfaces. |
| P2-5 | Dashboard/portal `innerHTML` rendering relies on a local `esc()` helper; served pages can be modified by their host. No XSS sink found with unescaped user data in this pass, but the pattern is fragile. | `index.html`, `verify.html`, `evidence.html` | Prefer `textContent`/DOM construction; keep "verify from clean clone" guidance. |
| P2-6 | Package surface incomplete: `package.json` has no `exports`/`main`/`types`, and `bin` exposes only `aegis` (not `aegis-mcp`/`aegis-verify`). `stellar-praesidium/top5` resolves only via the repo-local `tsconfig.json` paths mapping, so the typed subpath is not consumable as packaged. | `package.json`, `tsconfig.json`, `types/aegis.d.ts` | Add `exports` map (`.` + `./top5` + types) and full `bin` entries; test from a packed tarball in a clean directory. |
| P2-7 | Count drift in gate documentation: this audit re-ran JS **144 pass / 0 fail / 16 skipped** and Rust **58 passed** (sum of suites) at `b3be64f`, while TEST-RESULTS.md elite table says 142/57 and `scripts/validate.mjs` still labels expectations "124 pass / 57 pass". Labels lag reality in the safe direction, but a reviewer reproducing against stale expectations loses trust. | TEST-RESULTS.md; `scripts/validate.mjs` | Derive expected counts or drop counts from labels; update TEST-RESULTS.md per release. |

### P3 — hygiene

- `.gitignore` covers `node_modules/`, Rust targets, `__pycache__/` but
  not `.env*`, local DB files (`*.db`/`*.sqlite*`), or
  `validation-report.json` (written by `scripts/validate.mjs`). Add them
  before an operator commits a store or report by accident.
- Rust kernel: no `unsafe`, no `todo!`/`unimplemented!` in `rust/src/`;
  `unwrap`/`expect` confined to demo/bench/test-adjacent paths and one
  checked recovery invariant. JS: no `TODO`/`FIXME` markers found.
- CI is strong (SHA-pinned actions, least-privilege permissions,
  lockfile-exact `npm ci`, npm + cargo audit, CodeQL, EXECUTED-marker
  requirements so PostgreSQL/parity suites cannot silently skip) but JS
  "lint" is `node --check` syntax only — no ESLint. Stated honestly in
  the workflow; keep it stated.
- Supply chain: 2 runtime JS deps (`@stellar/stellar-sdk` 17.4.0,
  `stellar-gatecheck` 2.1.7) with an `axios` override pin that needs
  review on every SDK upgrade; Rust kernel zero mandatory deps,
  optional `postgres` 0.19; Soroban contract `soroban-sdk` 26.

## 4. "Exactly-once", defined effectively

Exactly-once *delivery* over an unreliable network with a human signer
outside the system is not attainable and Praesidium must never claim it. The
defensible claim is **effectively-once settlement under stated
preconditions**, decomposed into three separately testable guarantees:

**Identity.** An intended payout is identified by
`(sender, idempotency_key)` on a pinned network, bound to destination,
asset (native-normalized), stroop-exact amount, and memo. A retry with a
new key is a new payment by definition; a keyless payout has only
similarity protection, not identity.

**At-most-once authorization.** For one identity, at most one reservation
wins (`UNIQUE(sender, idempotency_key)` as database arbiter; advisory
locks for keyless similarity), the final gate binds exactly one live
reservation per payout plus the exact XDR bytes under the pinned
passphrase, and the one-time authorization burns `(network, xdrHash)`
before any wallet call. Scope limits: reservation guarantee holds only
within one logical store with durable commits (async-replication lag and
split stores void it); burn guarantee is per-process (P1-1); out-of-band
signing is outside the system by design (no custody).

**At-most-once proven effect.** A reservation transitions to settled only
via verified ledger evidence: successful transaction, hash equal to the
expected hash, exactly matching payment operation (sender, destination,
asset, stroop amount, exact memo incl. empty), bound operation index
when ambiguous, evidence identity `(network, hash, operation_index)`
unique across reservations, settled records never released or
overwritten, replay of identical evidence idempotent, conflicting
evidence rejected. Scope limit: classic `payment` operations only
(P1-6); proof is only as trustworthy as the Horizon view (P1-5).

**No false terminal state.** Submission outcome is one of
NOT_SUBMITTED / SUBMITTED / PENDING / CONFIRMED / FAILED / UNKNOWN.
CONFIRMED requires the ledger proof above; FAILED requires on-chain
failure or expired timebounds with no record; everything uncertain is
UNKNOWN/PENDING and is **never reissued**. Reissue planning starts only
from proven FAILED, through staged repair verification with fresh
evidence and explicit operator authorization, then re-reservation and
re-gating — so a recovery payment is a new identity linked by audit
trail, not a blind retry of the old envelope.

**What effectively-once does not promise:** that the payout will land
(liveness depends on signer, fees, issuer, network); that an UNKNOWN
payout resolves quickly (availability is traded for safety); that a
caller who mints fresh keys, splits stores, releases reservations early,
or signs DRAFT envelopes is protected. Each precondition is an operator
obligation and belongs in integration docs next to the claim.

## 5. STRIDE analysis

Trust boundaries: (a) caller/operator process ↔ Praesidium library/REST/MCP;
(b) Praesidium ↔ reservation/evidence store (PostgreSQL/SQLite/file/memory);
(c) Praesidium ↔ Horizon (read-only, untrusted for correctness, trusted for
availability only with fail-closed handling); (d) Praesidium → human signer /
wallet (unsigned handoff; signer and keys outside); (e) evidence exporter
↔ independent verifier (no trust; anchored head/count required);
(f) operator ↔ Soroban anchor contract (single authorized submitter).

| Threat | Where | Control in code | Residual |
|---|---|---|---|
| **S**poofing | REST caller; firewall approver; certificate issuer; anchor submitter | Optional shared bearer token; Soroban `require_auth` + single-submitter check | REST token optional + all-interface bind (P0-1); approvals/certificates unauthenticated (P0-2/P0-3); anchor submitter is a single key (testnet instance frozen by discarded ephemeral key) |
| **T**ampering | XDR after validation; receipt/bundle/chain; reservation record; policy object | XDR-to-plan binding under pinned passphrase; canonical length-prefixed SHA-256 digests; hash chain with `UNIQUE(prev_hash)`; conditional UPDATE/DELETE `WHERE status='reserved'` | Digest ≠ signature (anyone can reseal); fully rewritten bundle needs external head/count; DB credential holder is inside the boundary; policy tampering undetectable (P0-2) |
| **R**epudiation | Operator actions: reserve, confirm-similar, repair, reissue | Audit events with evidence digests on recovery transitions; receipt binds verdict/gate/recovery/reconciliation; anchor commits evidence head on-chain (testnet) | Actor identities are caller-asserted strings; no signed action log; anchor proves commitment time, not correctness |
| **I**nformation disclosure | REST/MCP errors; reservation IDs; evidence payloads; secret-shaped input | REST generic 500s (CodeQL stack-trace fix); secret refusal on SDK/REST/MCP; certificate hashes destination | MCP echoes exception text (P2-4); reservation IDs are bearer values inside the operator system; evidence bundles carry full payout details by design — handle as payment data |
| **D**enial of service | REST body/nesting; Horizon pagination; evidence size; reservation squatting | 1 MiB body cap, nesting depth cap 12, 20-page operation cap with completeness check, 100k receipt cap, reservation TTL | No REST rate limiting; keyless-similarity locks and TTL squatting can block legitimate payouts until expiry; Horizon outage ⇒ UNKNOWN holds (chosen) |
| **E**levation of privilege | Gate bypass (`{ok:true}`, serialized verdict); smuggled operations (accountMerge/setOptions/manageData); wrong-network signing | Live-object authorization identity (WeakMap), exact-envelope burn, unclaimed operation types refused, passphrase pinning at gate + wallet + authorization | Second process / out-of-band signer bypass by construction (P1-1); compromised wallet displaying different bytes than it signs is out of scope |

Out of scope, stated: operator key/wallet/host compromise, Stellar
consensus, fiat/KYC/sanctions, social engineering of the signer.

## 6. SQL injection / authentication / secret review (grep evidence)

Method: searched `src/`, `bin/`, `scripts/`, `demo/`, `rust/src/`,
`contracts/` for query construction and string interpolation, auth/token
handling, secret/key material, `eval`/`Function`/shell sinks, and
hardcoded credential patterns; then read every hit in context.

**SQL injection — none found.** All value-bearing queries are
parameterized: JS PostgreSQL `$1…$n` (`src/stores/postgres-store.mjs`,
`postgres-recovery.mjs`, `src/hashchain-store.mjs`), JS SQLite `?`
placeholders (`src/stores/sqlite-store.mjs`, `hashchain-store.mjs`),
Rust PostgreSQL `$1…$n` with bound parameters (`rust/src/pg_store.rs`).
The only interpolated SQL is DDL from constants: schema strings
(`POSTGRES_SCHEMA_SQL`, `GUARD_SCHEMA_SQL`, chain schemas, advisory-lock
literals) and one `ALTER TABLE … ADD COLUMN ${name} ${type}` in
`sqlite-store.mjs` where `name`/`type` come from the hardcoded
`SETTLEMENT_COLUMNS` allowlist, never from input. Template literals in
store modules otherwise build error messages and lock keys (lock keys are
passed as parameters to `pg_advisory_xact_lock(hashtext($1))`). Keep the
allowlist pattern; never interpolate identifiers from caller data.

**Authentication — minimal by design, weaker than it looks at the REST
edge.** No user accounts, sessions, or scopes anywhere. REST: optional
shared bearer token, non-constant-time compare, `/health` open, all-
interface bind (P0-1). MCP: unauthenticated stdio JSON-RPC (local-only
assumption; secret-shaped arguments refused). Library: caller-asserted
operator/approver identities (P0-2). Soroban anchor: real authentication
(`require_auth`, authorized-submitter equality, rotation) — the strongest
auth in the repo, on testnet only. Database credentials are entirely the
operator's; whoever holds them is inside the trust boundary (stated in
store headers — keep stating it).

**Secrets — no hardcoded production secret found.** No Stellar secret
seed, API key, or private key literal in product code. Signing exists
only outside the product path: ephemeral testnet keypairs in `demo/`
(generated, never stored) and `scripts/deploy-aegis-anchor.mjs` (optional
`AEGIS_ANCHOR_SECRET` env for a testnet deployer; passphrase pinned to
testnet in code so it cannot target mainnet; secret never printed).
Product surfaces refuse secret-shaped input (`S` + 55 base32 chars):
exact-string check in SDK/REST, embedded-match in MCP, StrKey kind
rejection in validation (P2-4 for the inconsistency). Test/CI/sim
PostgreSQL passwords are literal throwaway credentials for ephemeral
localhost containers — acceptable, but they normalize a pattern that must
never reach a real deployment; prefer generated per-run passwords in CI.
`.gitignore` gaps in P3. No `eval`/`Function` sinks; the one
`child_process` use spawns the bundled verifier with `process.execPath`
and argv array (no shell).

## 7. Interfaces (summary)

Full inventory, versioning rules, and compatibility policy:
[INTERFACES.md](INTERFACES.md). Headlines: Rust kernel
(`aegis-kernel` 0.2.0, zero mandatory deps) is the decision authority;
JS is Horizon/XDR transport plus mirrors that must not re-decide;
2,000-case parity vectors (`stellar-praesidium/parity-vectors/v1`) gate
disagreement in CI. Wire/file formats are domain-separated and versioned
(`stellar-praesidium/evidence-bundle/v1`, `…/evidence-jsonl/v1`,
`…/payment-receipt/v1`, `…/chain/v1`, `…/settlement-evidence/v1`,
`…/recovery-receipt/v1`, `…/plan/v2`, certificate `v:1`); REST is
`/v1/*` decision/read only with no sign/submit route; MCP exposes 7
read/decision tools (protocol `2024-11-05`). Gaps: package `exports`
missing (P2-6), signature layer JS-only (P1-2), REST authorization
serialization (P1-1).

## 8. Acceptance gates — honest status

| Gate | Status | Basis |
|---|---|---|
| JS suite | **PASS, re-run here:** 144 pass / 0 fail / 16 skipped (PostgreSQL skips without `AEGIS_PG_URL`) | `npm test` at `b3be64f`, this audit |
| Rust kernel suite | **PASS, re-run here:** 58 passed / 0 failed across suites (parity vectors included; marker requires `--nocapture`) | `cargo test` at `b3be64f`, this audit |
| TypeScript declarations | **PASS, re-run here:** `tsc --noEmit` exit 0 | `npm run typecheck`, this audit |
| PostgreSQL races/settlement/chain/recovery (8/32/100/200 clients, multi-process, crash, partition sim) | **Documented PASS in CI, not re-run here** (no server in this environment; EXECUTED markers required in CI so it cannot silently skip there) | `.github/workflows/ci.yml` `rust-postgres`; TEST-RESULTS.md |
| Parity differential (2,000 vectors, JS + Rust, generator drift check) | Documented PASS in CI; vectors present (`count: 2000`); JS/Rust suites above include parity tests | CI `parity-differential`; TEST-RESULTS.md CI-fix note |
| Soroban anchor (8 unit tests; testnet deploy + anchored evidence head) | Documented; contract ID/txs in docs/SOROBAN-ANCHOR.md; **testnet only, instance frozen** (ephemeral deployer discarded), not re-verified live here | docs/SOROBAN-ANCHOR.md |
| Testnet evidence (10 scenarios) | Documented; real hashes where a tx was involved, local/simulated parts labelled per scenario; not re-fetched here | docs/TESTNET-EVIDENCE-10.json |
| Python verifier (7 tests), elite demo, benchmarks | Documented PASS; not re-run here; benchmarks are single-VM local decision cost, not capacity/SLO | TEST-RESULTS.md; docs/BENCHMARKS-ELITE.md |
| CI on current HEAD `b3be64f`; CodeQL; dependency audits | **Not verified in this audit** (last documented green runs predate this HEAD; do not cite as current) | TEST-RESULTS.md |
| Independent validation / security audit / pilot / mainnet | **NOT DONE — 0 / 0 / 0 / none.** Blind operator run exists and is explicitly not external validation | CLAIMS.md; docs/BLIND-VALIDATION-20261225.md |
| Production readiness (multi-host, failover, hosted auth, signed certs/approvals) | **NOT PROVEN / NOT BUILT** (P0-1…P0-3, P2-1) | §3 |

Gate discipline worth keeping: EXECUTED markers, parity floor
(≥2,000, count derived from the vectors file after the stale-marker CI
failure), lockfile-exact installs, SHA-pinned actions. Gate debt: stale
expected counts in labels (P2-7), syntax-only JS lint, no coverage
threshold claimed (none measured — do not invent one).

## 9. Competitiveness

Positioning: beside SDP/wallets/x402 facilitators, not replacing them;
the wedge is the uncertain middle between deciding to pay and proving
effectively-once settlement. Differentiators with evidence: closed loop
in one receipt chain; duplicate prevention **before** signing with a
database arbiter and CI race proof; envelope-vs-intent/plan binding;
UNKNOWN as a first-class, never-reissued state; staged repair
verification; verifiability as a feature (claims→tests mapping, four
verifier implementations JS/Rust/Python/browser, parity regime, reviewer
package); Rust kernel with zero mandatory dependencies; no-custody blast
radius. Where the field is stronger (from prior sampling of ~95 builds,
23 Dec; not re-sampled here): on-chain enforcement, mainnet value moved,
consumer surfaces, ZK privacy, live-fund demos, and traction. Honest
moat assessment: **none yet** — the loop is copyable; the accumulated
adversarial corpus and evidence plumbing are months of edge cases, not a
network effect. Conversion path, in order: (1) independent reproduction,
(2) one real pilot, (3) signed certificates/approvals + REST hardening
(P0), (4) 60-second demo on real surfaces. Until (1)–(2): *the most
completely verifiable payment-assurance loop in its class, unproven in
the market* — a contender's position, not a winner's. No competitor
scores are claimed; none were measured in this audit.

## 10. Recommended sequence

1. **Trust first (zero code):** independent reproduction + pilot outreach
   with the existing reviewer package; publish result either way.
2. **P0 code:** REST bind/auth defaults; signed policy/approvals;
   signed-or-renamed certificate.
3. **P1 code:** shared signing-burn registry + REST response hygiene;
   autopilot onto the proven settlement path + persistence; stroop-exact
   JS amounts; Horizon unknown-propagation + dual-source mode;
   signature-layer parity or explicit JS-policy scoping; settlement
   proof scope decision (P1-6).
4. **Packaging:** `exports`/`bin` completeness with packed-tarball test;
   gate-label count hygiene; `.gitignore` additions.
5. **Only then:** hosted offering design (gateway, tenancy, rate limits),
   physical multi-host proof, mainnet anchor with retained operator key.

*End of report. Findings are operator-assessed from code reading and the
re-runs stated; absence of a finding is not proof of absence.*
