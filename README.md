# STELLAR PRAESIDIUM

## Never Lose Track of a Stellar Payout.
> **New here, or not technical?** Start: https://mohamad824.github.io/stellar-praesidium/start.html · Dashboard: https://mohamad824.github.io/stellar-praesidium/dashboard.html (demo data labelled SIMULATION)

**Prevent duplicate marketplace payouts, resolve uncertain payment
outcomes, and verify every settlement with ledger-backed evidence.**

Built first for **marketplace payout operators using Stellar** — paying
hundreds of sellers per run, where a duplicate payout, a recipient who
cannot receive, or an UNKNOWN outcome becomes support cost and audit
risk. Secondary markets: payroll, remittance, and batch disbursement.

1. **Prevent duplicate payout attempts.**
2. **Recover uncertain transaction outcomes** — UNKNOWN investigated by hash, never blindly resubmitted.
3. **Verify settlement with ledger-backed evidence** anyone can check offline.

500-payment demo (SIMULATED): `npm run demo:market-fit` · Real testnet: `npm run operator:100` · Quickstart: [docs/DEVELOPER-QUICKSTART.md](docs/DEVELOPER-QUICKSTART.md) · Positioning: [docs/PRODUCT-POSITIONING.md](docs/PRODUCT-POSITIONING.md) · Market-fit: [docs/FINAL-MARKET-FIT.md](docs/FINAL-MARKET-FIT.md) · SDP: [docs/SDP-REAL-INTEGRATION-REPORT.md](docs/SDP-REAL-INTEGRATION-REPORT.md) · Pilot: [docs/EXTERNAL-OPERATOR-PILOT.md](docs/EXTERNAL-OPERATOR-PILOT.md) · Judge: [docs/JUDGE-60-SECOND-DEMO.md](docs/JUDGE-60-SECOND-DEMO.md) · Reproduce: [docs/FINAL-REPRODUCIBILITY-REPORT.md](docs/FINAL-REPRODUCIBILITY-REPORT.md)

Pilot 0, independent reviewer 0 — market demand is not yet customer-proven. Agent wallets decide how much an agent can spend. Praesidium ensures every payment is authorized, safely executed, recoverable, and independently verifiable.
**Judge in 30 seconds:** payout operators cannot safely retry a Stellar payment whose outcome is uncertain — retrying can pay twice, waiting strands the seller. **VALIDATE** → **PROTECT** (no duplicates) → **RECOVER** UNKNOWN by ledger proof, never blind retry → **VERIFY** with checkable evidence.
Provenance: [docs/EVIDENCE-PROVENANCE.md](docs/EVIDENCE-PROVENANCE.md) · E2E testnet: [docs/STELLAR-END-TO-END-REPORT.md](docs/STELLAR-END-TO-END-REPORT.md) · Performance: [docs/PERFORMANCE-METHODOLOGY.md](docs/PERFORMANCE-METHODOLOGY.md) · Boundary: [docs/MULTI-HOST-SECURITY-BOUNDARY.md](docs/MULTI-HOST-SECURITY-BOUNDARY.md) · Buyer/pilot/market: [docs/BUYER-PROBLEM-MAPPING.md](docs/BUYER-PROBLEM-MAPPING.md) · Readiness: [docs/FINAL-READINESS-REPORT.md](docs/FINAL-READINESS-REPORT.md)
**In one sentence:** Stellar Praesidium protects marketplace payouts against duplicate payments, uncertain settlement outcomes, and unsafe recovery.
It complements the Stellar SDK, Horizon/RPC, SEP standards, SDP,
wallets and signers — it replaces none of them, holds no keys, and never
signs or submits.

**Judge walkthrough:** 30 seconds — this screen (problem + who). 2 minutes —
VALIDATE → PROTECT → RECOVER → VERIFY below. 2–5 minutes —
`npm run demo:core` (SIMULATED, five outcomes) or the live testnet demo.
5–10 minutes — `./verify.sh`, `npm run judge:path`, docs/INDEX.md evidence.

**Plain language first** (technical names live in developer docs):
Duplicate Guard = Duplicate Payment Protection · Recovery Intelligence =
Safe Payment Recovery · Proof Network = Verifiable Payment Evidence ·
Final Signing Gate = Payment Authorization Check · Sentinel = Payment Risk
Monitoring · Differential Testing = Cross-Implementation Testing ·
Fuzz Regression = Automated Edge-Case Testing.

**Market clarity:** marketplace payout operators (then payroll/remittance/
batch teams) lose money and support time when a payout is duplicated, a
recipient cannot receive, or a timeout leaves the outcome UNKNOWN. Stellar
infrastructure settles transactions; it does not by itself give an operator
an independent duplicate-protection, UNKNOWN-recovery, and audit-evidence
layer across their own systems. That layer is Praesidium. Who would pay and
how often this bites are unproven: pilot 0, willingness-to-pay not measured
(instruments in docs/MARKET-FIT.md; outreach to two SDP-based operators sent
25 Dec 2026, no reply claimed).

One workflow: **VALIDATE → PROTECT → RECOVER → VERIFY**

**VALIDATE** check before execution · **PROTECT** prevent duplicate/
unauthorized execution · **RECOVER** resolve uncertain/failed safely ·
**VERIFY** prove outcomes with verifiable evidence.

**Business layer:** marketplace payout operators cannot safely retry a
payment when its outcome is uncertain — retrying can pay a seller twice,
waiting strands the seller. Praesidium prevents duplicate payouts,
determines whether a payment actually settled, and provides verifiable
evidence. **Technical layer** (below the first screen): Rust kernel,
PostgreSQL idempotency, signing authorization, XDR binding, Ed25519,
Merkle proofs, Soroban anchoring, Horizon verification, adversarial
testing.
(`npm run demo:core`, five scenarios, SIMULATED labeled; real
testnet via `npm run operator:100`). SDP handles disbursement
operations, Stellar handles settlement infrastructure, Praesidium
independently assures payment policy, duplicate protection,
recovery, and evidence — it replaces none of them. Feature
inventory: [docs/FEATURE-INVENTORY.md](docs/FEATURE-INVENTORY.md) ·
Core workflow: [docs/CORE-WORKFLOW.md](docs/CORE-WORKFLOW.md) ·
Market fit: [docs/MARKET-FIT.md](docs/MARKET-FIT.md)

<!-- docs-consistency: v1
status: current
commit: d15bda0
timestamp: 2026-12-25T20:40:00Z
reproduction: npm ci && npm run judge:path && npm test && node scripts/docs-consistency.mjs
result: synchronized to anchor d15bda0; JS 573 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

> **Canonical test count (26 Dec 2026, anchor `d15bda0`, `npm test` re-run): JS 573 pass / 0 fail / 31 skipped; Rust 62 pass / 0 fail.** Any other count anywhere in this repo is a dated historical checkpoint, labelled historical — not the current result.

**The one demo — one problem, one flow, one proof:**
*Problem:* a marketplace payout times out; the operator cannot tell whether
the seller was paid, and retrying can pay twice.
*Flow:* `npm run demo:60-7` — payout validated → duplicate attempt blocked →
outcome UNKNOWN → blind retry refused → ledger evidence checked → settled.
*Proof:* the run prints a signed receipt that verifies, and the same receipt
tampered is rejected; `--testnet` read-back checks the real Soroban anchor
on Stellar testnet. Simulated steps are labelled SIMULATION; real testnet
evidence (operator:100, SDP ledger 6434451, x402 ledger 6443840) is separate.


**Evidence environments — never conflated:**

| Environment | What it proves | Examples |
|---|---|---|
| In-process | Logic/durability on one VM (SQLite, child-process SIGKILL) | judge-ready-9 crash/restore, in-process concurrency ladder 1/8/32/100/200, in-process benchmark (not PostgreSQL, not production) |
| PostgreSQL CI | Concurrency/failover against real PostgreSQL in GitHub Actions | PostgreSQL multi-process races 8/32/100/200 clients, backup/restore/recovery logical-export test, PostgreSQL reserve benchmark in CI (run 51885783096: p50 0.97 ms / p95 1.15 ms / p99 1.24 ms, n=100; CI numbers, not a production SLO), multihost chaos, two-VM physical chaos |
| Simulation | Behaviour under injected faults/fixtures, labelled SIMULATION | simulated disk-full ENOSPC (simulation, not physical disk validation), demo:60-7, operator pilot sim, MPP fixtures |
| Testnet | Real Stellar testnet execution/ledger evidence | operator:100, SDP 7.2.0 ledger 6434451, x402 settle ledger 6443840, Soroban anchor |

**Shared durable registries + strict-default config (26 Dec 2026):**
every security registry (approval replay, signing burn, signing
authorizations, intent replay, receipt conflicts, operator key
registry) has a PostgreSQL shared-storage backend
(`src/stores/postgres-registries.mjs`, multi-process exactly-one-winner
proven in CI); file registries remain and are labelled single-host
(`shared: false`). Permissive single-operator mode now returns
structured high-severity warnings on every evaluation. Strict mode
is **opt-in, not automatic**: with nothing configured the actual
default is permissive `single-operator` (local/demo use, warned on
every evaluation); `deploymentMode: 'strict'`/`'multi-operator'`,
`PRAESIDIUM_DEPLOYMENT_MODE`, `PRAESIDIUM_STRICT_DEFAULT=1`, or
`requireExplicitDeploymentMode` /
`PRAESIDIUM_REQUIRE_EXPLICIT_DEPLOYMENT_MODE=1` (unconfigured =
DENY) prevent a multi-operator deployment silently running the weak
configuration, and a deployment declaring production
(`PRAESIDIUM_PRODUCTION=1` or `NODE_ENV=production`) refuses REST
startup unless multi-operator/strict is explicit. Production/multi-operator deployment must set strict/multi-operator
explicitly AND use PostgreSQL: multi-operator approval evaluation
refuses file/memory replay registries
(`POSTGRES_APPROVAL_REPLAY_REGISTRY_REQUIRED`, async API), and the
production REST gate refuses file/SQLite/memory guards — only a
PostgreSQL-shared guard (`DATABASE_URL` in the CLI) starts. If
PostgreSQL is unavailable those paths fail closed with no in-memory
fallback. File registries are single-host only, for labelled local
single-operator use. Shared PostgreSQL is not proof of production HA. Detail:
docs/SHARED-REGISTRIES-STRICT-DEFAULT-20261226.md. Pilot 0,
independent reviewer 0, WTP not measured.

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

Concurrency evidence is reported separately by environment and the
two results are not interchangeable: the in-process ladder
(1/8/32/100/200 identical instructions, exactly one winner) proves
exactly-one-winner inside a single process, while the PostgreSQL
multi-process races (8/32/100/200 clients in CI) prove it across
processes against a real PostgreSQL arbiter. Neither substitutes
for the other.

Failure-scenario PASS values are computed from actual results (record
counts, hash-chain verification, duplicate/lost counters) — never set
manually. A tampered or truncated restore fails verification.

**Payment Assurance Infrastructure**

**Secure Every Payment. Recover Every Failure.**

GateCheck + SettleBack = Stellar Praesidium

> Renamed from Stellar Aegis on 25 Dec 2026 to avoid a name collision with an
> unrelated Stellar project. Historical dated reports and hash-chained testnet
> evidence keep the original name; protocol format identifiers are unchanged.

- **Praesidium Validate** — GateCheck engine. Preflight recipient check, verdict
  GO / RISKY / WILL FAIL with reasons (GO is not a guarantee), unsigned
  repair plan per signer.
- **Praesidium Execute** — payment execution as unsigned handoff: anti-duplicate
  reservation (Duplicate Guard, idempotency-key bound) and the final gate
  `verifyBeforeSigning` (sequence freshness + reservation binding + XDR
  bytes bound to the validated plan under a pinned network passphrase;
  failure = DRAFT — DO NOT SIGN, reservations released). A passed gate
  issues a one-time signing authorization (unsigned authorization is
  in-process only; a file-backed signed authorization registered in the durable
  signing authorization registry, pinned authorizer key, may be consumed
  exactly once cross-process on one host/shared filesystem, not
  multi-host; a PostgreSQL-backed signed authorization is shared
  across hosts using the same PostgreSQL database, not proof of
  production HA; a serialized token alone never authorizes signing): tampered or
  substituted envelopes, forged/serialized verdicts and duplicate
  signing are refused by the wallet adapter. Praesidium never signs and never
  submits: execution is the operator's human signer outside Praesidium.
  No custody, no keys. See [SECURITY.md](SECURITY.md).
- **Praesidium Recover** — SettleBack engine. Monitor outcome in explicit
  states (NOT_SUBMITTED / SUBMITTED / PENDING / CONFIRMED / FAILED /
  UNKNOWN — uncertain is never confirmed and never reissued), diagnose
  root cause per operation, recovery plan as unsigned XDR per signer,
  reconcile expected vs on-chain one-to-one.
- **Payment Risk Monitoring / Safe Payment Recovery / Verifiable Payment Evidence** (Sentinel / Recovery Intelligence / Proof Network in developer docs) — deterministic anomaly monitoring (HOLD/UNKNOWN), failover safety with fencing (never promote an unsafe standby), Merkle batch proofs with offline verification. See [docs/ELITE-ENGINEERING-REPORT.md](docs/ELITE-ENGINEERING-REPORT.md) and [docs/INTERFACES.md](docs/INTERFACES.md).
- **Praesidium Verify** — cryptographic evidence. Receipt binding verdict, gate,
  recovery and reconciliation; every claim mapped to reproducible evidence
  in CLAIMS.md.

One closed loop, one receipt. Praesidium sits beside SDP, wallets and x402
facilitators; it does not replace them.

**Independent Payment Assurance for the Stellar Ecosystem.**
**Works with Stellar. Protects what happens around every payment.**
The ecosystem-native layer (`src/ecosystem.mjs`) complements SDP,
Stellar RPC/Horizon, the SDK, wallets/signers, and x402/MPP
facilitators — policy-as-code, cross-system idempotency, independent
reconciliation, verifiable receipts, and an execution authorization
gate, without recreating bulk processing, RPC, wallet infrastructure,
submission, or SDP retry/channel-account management. The SDP adapter
was tested against an actual SDP 7.2.0 deployment on testnet
(operator-run local, 25 Dec 2026: real disbursement paid, SUCCESS
at ledger 6434451, smoke mapped 1/1 with Horizon verification; not
a third-party tenant, not production). See
[docs/SDP-LIVE-DEPLOYMENT-20261225.md](docs/SDP-LIVE-DEPLOYMENT-20261225.md),
[docs/ECOSYSTEM-COMPATIBILITY.md](docs/ECOSYSTEM-COMPATIBILITY.md),
[docs/MODULE-MAP.md](docs/MODULE-MAP.md) (one architecture map),
[docs/INDEX.md](docs/INDEX.md), and `npm run compare:ecosystem`.

Version 0.2.0 · Repo: https://github.com/mohamad824/stellar-praesidium
Demo60: https://mohamad824.github.io/stellar-praesidium/ · Evidence: https://mohamad824.github.io/stellar-praesidium/evidence.html

Judges: start at the [judge page](judge.html) and the [live end-to-end testnet demo](live.html) (Freighter connect or one-click disposable; pain evidence in docs/PAIN-EVIDENCE.md, pilot 0) — problem, architecture, one-command `./verify.sh` reproduction, demo verification and honest limits.

## Judge path — 60 seconds, Node only (start here)

Prerequisite: Node ≥ 22.13. No PostgreSQL, no Rust/cargo, no keys;
nothing is signed or submitted.

```bash
npm ci            # once, after clone (JS dependencies only)
npm run judge:path  # ONE run, 4 stages (below); exit 0 only if 4/4 PASS
npm run judge     # the 60-second path; must finish in <60s
```

`npm run judge:path` (`scripts/judge-path.mjs`) is the single
four-stage story in one offline, deterministic run — (1) payment
succeeds (validate GO → reserve → final gate → ledger proof),
(2) duplicate rejected under the same sender + idempotency key,
(3) UNKNOWN investigated and resolved by ledger proof with zero
reissues, (4) missing-trustline failure repaired (unsigned repair
plan → staged repair verification → reissue → settlement verified).
Account/Horizon evidence there is labelled **local simulation**
(fixture data through the production engines; nothing signed,
submitted, or settled on any network); the real testnet
counterparts (S1, S4/S10, S6/S7, S3) are referenced, not contacted:
`docs/TESTNET-EVIDENCE-10.json` (a slow Horizon in live paths degrades
to `HORIZON_UNAVAILABLE_STALE`, never to substituted data). Current headline: JS suite: 573 pass / 0 fail / 31 skipped
(PostgreSQL suites skip locally without a server and run in CI).

`npm run judge` (`scripts/judge-60.mjs`) runs the 9-scenario judge
demo offline — 8 PASS + testnet anchor **UNVERIFIED** (honestly
labelled, never upgraded to PASS) — plus a Horizon reachability
probe capped at 3 seconds. A slow or unreachable Horizon degrades
to the explicit label `HORIZON_UNAVAILABLE_STALE`: no data is
substituted, the outcome stays UNKNOWN/unavailable, and the run
still completes inside the budget. Variants: `npm run judge --
--offline` (no network at all), `npm run judge -- --live-anchor`
(read-only live anchor check inside an 8s total network budget;
UNVERIFIED on any network failure). Full validation is separate and
heavier (`npm run validate`: JS suite + Rust kernel; PostgreSQL
suites run in CI) — it is not needed for the judge path.

## Pain evidence — operator-run daily scan (public mainnet data)

Operator-run daily scan of public mainnet data (SettleBack
`daily-scan` branch; each row labelled by how it was produced).
**Pilot 0** — this is pain evidence, not a pilot, customer,
independent validation, or traction.

| generated (UTC) | source | scanned mainnet tx | failed | payout-relevant failures (filtered) |
|---|---|---|---|---|
| 2026-12-23T08:01Z | GitHub Actions workflow | 5,000 | 756 | 154 |
| 2026-12-23T08:25Z | operator local re-run (not the workflow) | 5,000 | 1,004 | 94 |
| 2026-12-24T09:24Z | GitHub Actions workflow | 5,000 | 2,201 (44.02%) | 174 |
| 2026-12-25T09:32Z | GitHub Actions workflow | 5,000 | 1,650 | 205 |

Latest window: ledgers 66179921–66179936 (2026-12-25T09:32Z scan).
Payout-relevant = payment / path-payment / create-account failures in
the classes `op_underfunded`, `op_no_destination`, `op_no_trust`,
`op_line_full`, `op_not_authorized`. Trading-offer failures and
slippage guards are **excluded** — most mainnet failures are trading
bots, and this project does not claim them as payout pain. An earlier
unfiltered count (244) was corrected to 154 the same day; the
correction is published with the scan. Source (public, refetchable):
`https://github.com/mohamad824/stellar-settleback/blob/daily-scan/docs/daily-scan.md`
and `data/daily-scan-history.json` on the same branch. Full page:
[docs/PAIN-EVIDENCE.md](docs/PAIN-EVIDENCE.md).

## Self-service pilot recovery check (bring your own hash)

```bash
npm run pilot:self-service -- --network testnet --hash <64-hex-tx-hash>
npm run pilot:self-service -- --network public \
  --csv docs/examples/self-service-pilot-sample.csv --out my-report
```

`--network testnet|public` is required and explicit (no silent
default). Input is one `--hash` (with optional
`--expected-destination/--expected-amount/--expected-asset`) or a CSV
(`hash,expected_destination,expected_amount,expected_asset`). Output
is a recovery report in JSON + Markdown classifying each hash
CONFIRMED / FAILED / UNKNOWN / HOLD from read-only Horizon lookups:
404 is UNKNOWN/NOT_FOUND (never blind-retry), an expected-terms
mismatch is HOLD, a timeout is UNKNOWN + HOLD, and invalid hashes and
secret keys are refused. No custody, nothing signed or submitted.
Running it is **not** a pilot — pilot count stays 0 until a real
operator publishes a real payout gated by Praesidium. See
[docs/SELF-SERVICE-PILOT.md](docs/SELF-SERVICE-PILOT.md). External
systems (SDP or an operator backend) integrate through the generic
adapter in `src/external-payment-adapter.mjs` — the external system
keeps disbursement and signing; see
[docs/SETTLEBACK-EXTERNAL-INTEGRATION.md](docs/SETTLEBACK-EXTERNAL-INTEGRATION.md).

## Reproduce in one command; publish pass, fail, or disagreement

```bash
./verify.sh            # or equivalently: npm run reproduce:one
npm run validate       # full package (judge:path, JS suite, Rust)
```

Independent reviewer remains **0**: nobody outside the author has
published a reproduction yet. If you run it, publish the result —
pass or fail — with the exact commit, commands, and unedited output:
use the **Independent validation report** issue template for a
reproduction, or the **Validation disagreement** template
(`.github/ISSUE_TEMPLATE/validation-disagreement.yml`) to dispute a
specific claim with your evidence and output. A disagreement with
evidence is a successful validation outcome. Full protocol:
[docs/INDEPENDENT-VALIDATION.md](docs/INDEPENDENT-VALIDATION.md) §11.

## Operator batch workflow (CSV in, evidence out)

Batch payout operators: import 100+ recipients from CSV, get an
explainable SAFE / WARNING / BLOCKED / UNVERIFIED risk summary
(duplicate recipients/requests flagged, BLOCKED/UNVERIFIED never
signable), keep signing authority, reconcile against the ledger,
recover UNKNOWN by hash, receive HMAC-signed webhooks, export
cryptographic evidence. Sample data: `samplePayoutCsv(100)`;
self-service testnet pilot: `npm run pilot` (pilot count today: 0).
One-command journey: `npm run operator -- payouts.csv --sender G... --out operator-out`
(CSV -> risk -> reserve -> unsigned XDR -> final gate -> report; offline
stays DRAFT — DO NOT SIGN). See docs/OPERATOR.md.

```js
import { parsePayoutCsv, classifyOperatorBatch } from 'stellar-praesidium';
const batch = classifyOperatorBatch(parsePayoutCsv(csvText));
console.log(batch.summary); // { SAFE, WARNING, BLOCKED, UNVERIFIED }
```

```mermaid
flowchart LR
  CSV --> Validate --> Authorize --> Execute[Execute: unsigned handoff]
  Execute --> Reconcile --> Recover --> Verify[Verify: offline proof]
  Sentinel -. monitors .-> Validate
```

Reports: docs/TOP5_TECHNICAL_REPORT.md · docs/MARKET_FIT_REPORT.md ·
docs/SECURITY_MODEL.md · COMPETITIVE-ANALYSIS.md ·
docs/INDEPENDENT-VALIDATION.md · docs/DEMO-SCRIPT.md

## Why Praesidium exists (competition positioning)

**The problem.** Sending a Stellar payment is easy; knowing it landed
exactly once is not. A payout can fail before submission (missing
trustline, insufficient balance, unauthorized asset), fail on-chain,
or — the dangerous case — end in an **uncertain** state: the
transaction was submitted, the response was lost, and nobody can say
whether the recipient was paid. Most tooling stops at "submit and
check the hash." Operators are left reconciling spreadsheets against
Horizon by hand, and every manual retry is a chance to pay twice.

**Why validation alone is insufficient.** A preflight check
(GateCheck's GO / RISKY / WILL FAIL) answers "should this payment
work *right now*?" State moves between the check and the signature:
trustlines are removed, balances drain, sequence numbers are
consumed by other transactions. A GO verdict is a snapshot, not a
guarantee — so Praesidium re-checks at the final gate immediately before
signing (`verifyBeforeSigning`: sequence freshness + reservation
binding), and fails closed (DRAFT — DO NOT SIGN) when sequence
metadata is missing. Validation without a final gate and without
recovery is a warning label, not payment assurance.

**The uncertain-outcome danger.** The worst payout state is not
FAILED, it is UNKNOWN. Reissue an UNKNOWN payout that actually
settled and the recipient is paid twice; abandon one that did not
settle and the recipient is never paid. Praesidium treats UNKNOWN as a
first-class state: settlement is proven from the ledger (successful
transaction + exactly matching payment operation + bound operation
index + exact memo), never from a bare hash or an operator's say-so,
and unknown/ambiguous failure classes escalate to manual review
instead of auto-reissuing.

**Duplicate prevention.** Every payout reserves against
`(sender, idempotency_key)` before it can reach a signer — in the
Rust Duplicate Guard, and transactionally in PostgreSQL
(`UNIQUE(sender, idempotency_key)`) where 8/32/100-client concurrent
races in CI produce exactly one winner. Retries, double-clicks,
queue redeliveries and racing workers collapse to one reservation;
everything else is rejected before signing, not detected after
paying twice. (Honest limits: CI races are multi-client simulation
on one server, plus one operator-run physical two-VM chaos PASS
(run 51739053477, verdict 16/16, standby 63/63, duplicate=0,
  lostAcked=0/18, lostSyncAcked=0/10, 3 partition cycles,
  fencing epoch 1→2; strengthened over run 51722520659, 13/13)
  across two
separate runner VMs — chassis/AZ anti-affinity not guaranteed by
GitHub, not a production multi-server deployment, and an
async-replication failover can lose a committed reservation; see
docs/INDEPENDENT-VALIDATION.md §9.)

**Recovery, staged and verified.** When a payout does fail, Praesidium
Recover diagnoses the root cause per operation and walks a staged
state machine (diagnosed → repair required → repair proposed →
repair executed by operator → repair verified → reissue eligible →
reissue proposed → settlement verified). A generated plan proves
nothing; a submitted repair proves only submission. Reissue
eligibility requires fresh trustline/balance/authorization evidence
re-read from the ledger, revalidated immediately before reissue.
Unknown, stale or ambiguous evidence fails closed. Every transition
writes an audit event with an evidence digest.

**Independent verification.** Every claim in CLAIMS.md maps to a
reproducible test, and docs/INDEPENDENT-VALIDATION.md gives an
outside reviewer the threat model, assumptions, exact reproduce
commands, expected results and known limitations to check us without
our help. Receipts bind verdict, gate, recovery and reconciliation
with SHA-256 integrity and a replay registry, including a
cross-language Rust/JS digest vector — evidence a third party can
recompute, not a dashboard they must trust. Stated plainly: **no
independent reviewer has done this yet, customer pilot is 0, and
there is no security audit.** The package exists so that can change.

**Praesidium vs GateCheck vs SettleBack.** GateCheck (BUIDL 55075)
*prevents*: preflight verdict and unsigned repair before you sign.
SettleBack (BUIDL 56196) *recovers*: diagnosis, staged repair
verification and reconciliation after a payout fails or goes
uncertain. Stellar Praesidium is the combined closed loop above both —
Validate (GateCheck engine) → Execute as unsigned handoff with
anti-duplicate reservation and final gate → Recover (SettleBack
engine) → Verify (cryptographic receipt) — one loop, one receipt,
sitting beside SDP, wallets and x402 facilitators rather than
replacing them. Neither predecessor alone covers the uncertain
middle: GateCheck cannot tell you whether a submitted payout
settled; SettleBack alone does not stop the duplicate before
signing. Praesidium exists to close that gap.

**Concrete use case.** A remittance or payroll operator sends 500
USDC payouts on Stellar every Friday. One recipient removed their
USDC trustline on Thursday; another payout times out after
submission; a worker restarts and redelivers a batch. With Praesidium:
preflight flags the missing trustline with an unsigned repair plan
for the recipient; the final gate blocks any payout whose sequence
went stale while the batch was prepared; the redelivered batch hits
existing reservations and is rejected instead of paying twice; the
timed-out payout stays UNKNOWN until ledger evidence proves whether
it settled, and only then is it marked settled or made
reissue-eligible after verified repair; the operator signs each
surviving unsigned XDR with their own keys (Praesidium never signs,
never submits, holds no custody) and files one receipt per payout
binding verdict, gate, recovery and reconciliation. This scenario is
exercised in simulation (including a 100-payment recovery
simulation) — it is **not** a customer pilot, and no operator runs
Praesidium in production today.

## Rust decision kernel (main engine)

Rust is the main engine of Praesidium (`rust/`, crate `aegis-kernel`): verdict
aggregation, anti-duplicate reservation, final gate, diagnosis
classification, staged recovery repair verification, Praesidium Verify
receipts, fee-bump replace-by-fee pricing and explicit submission
states. The kernel does not parse XDR: envelope bytes are bound to the
plan in the JS transport layer (`src/signing-gate.mjs`) before a READY
verdict — do not sign on a kernel verdict alone. The Rust core has zero
mandatory external dependencies, while PostgreSQL is an optional
feature (`postgres`) with additional dependencies. The JavaScript layer is the Horizon/XDR transport
(live reads, unsigned XDR via the official Stellar JS SDK) and must not
re-decide what the kernel decides.

```
cargo test --manifest-path rust/Cargo.toml
cargo run --manifest-path rust/Cargo.toml -- demo
npm install
npm test
node bin/aegis.mjs check <destination> <amount> [CODE:ISSUER]
node bin/aegis.mjs recover <txHash>
node bin/aegis-mcp.mjs   # MCP stdio server (decision/read tools only)
```

## Authenticated P0 surfaces (25 Dec 2026)

Three gaps closed with real Ed25519 cryptography (`src/operator-auth.mjs`,
`src/persistent-recovery.mjs`; regression suite
`test/p0-authenticated.test.mjs`, 10 tests; report
[docs/P0-AUTHENTICATED-20261225.md](docs/P0-AUTHENTICATED-20261225.md)):

- **Signed Proof Certificate:** certificates are Ed25519-signed by an
  issuer key held **outside the repo** (vault/env; `*.pem`/`*.key`
  gitignored, no default key). The previous digest-only certificate was
  forgeable by recomputing the digest — unsigned issuance is now refused
  and unsigned certificates verify INVALID. Verification is independent
  (certificate + pinned issuer public key) and fails closed without
  pinned trust.
- **Authenticated Approval & Policy:** firewall approvals must be
  Ed25519-signed, bound to the transaction fingerprint + policy digest,
  expiring, and replay-checked (file-backed nonce registry survives
  restarts); plain-string approvals count for nothing. Policies can be
  signed (`signPolicy`); an edited/forged/expired signed policy fails
  closed, never falls back to the unverified body. Multi-operator
  deployments set `deploymentMode: 'multi-operator'` on
  `evaluateFirewall`/`evaluatePolicy`: a signed policy is then
  mandatory (plain policy objects are DENY) and, when the policy
  requires approvals, a persistent approval replay registry
  (`FileApprovalReplayRegistry`) is mandatory — no registry or an
  in-memory one is refused, so consumed approval nonces cannot be
  replayed after a restart. Policy-signer keys carry the same
  lifecycle as receipt issuers: validity window + revocation on the
  pinned entry, and rotation/revocation windows via the operator
  key registry role `policy-signer`
  (`verifySignedPolicyWithKeyRegistry`). Regression suite
  `test/p1-deployment-mode.test.mjs`; gap analysis
  [docs/SECURITY-GAP-ANALYSIS.md](docs/SECURITY-GAP-ANALYSIS.md).
- **Persistent Recovery Autopilot:** `PersistentRecoveryAutopilot`
  persists UNKNOWN cases to an atomic, hash-chain-audited state file;
  after a restart, pending cases resume as UNKNOWN/WAIT_NO_RETRY (no
  reissue path exists), terminal outcomes replay idempotently without
  re-querying the ledger, and tampered state fails closed. Single-writer
  file; multi-process writers use `PostgresRecoveryRepository`.

- **Operator key rotation/revocation registry**
  (`src/operator-key-registry.mjs`, `test/operator-key-rotation.test.mjs`,
  8 tests): append-only hash-chained event log signed by a pinned
  registry admin key, covering certificate issuers and
  evidence-registry authorizers. Register/rotate require proof of
  possession; rotation preserves pre-rotation documents and refuses
  post-rotation old-key use; revocation refuses the compromise
  window (fully retroactive when unknown); tampered/unpinned
  registries fail closed. Limits: issuer-asserted timestamps can be
  backdated into a trusted window (revocation bounds, not erases),
  the admin key needs cold custody, the registry does not itself
  call on-chain `rotate_authorizer`, and an operator-run ceremony drill with ephemeral keys
  run 25 Dec 2026 (19/19, testnet-anchored;
  docs/KEY-ROTATION-CEREMONY-20261225.md), not a production
  ceremony.

Operator-run only: pilot 0, independent reviewer 0, not production-ready.

## Roadmap P0–P3 (24 Dec 2026)

- **P0 security:** final gate fails closed on missing sequence metadata;
  reissue explicit allowlist (unknown = manual review); regression tests
  in Rust + JS. Signing security (Task C, 24 Dec 2026): XDR tamper after
  validation, gate bypass (forged/serialized verdict), duplicate signing,
  and network/account/sequence/reservation mismatch are all refused —
  adversarial suite `test/signing-and-recovery-states.test.mjs` (21 tests);
  explicit submission states in JS + Rust mirror, uncertain never
  confirmed. Docs: [SECURITY.md](SECURITY.md),
  [ARCHITECTURE.md](ARCHITECTURE.md), [THREAT-MODEL.md](THREAT-MODEL.md),
  [TEST-RESULTS.md](TEST-RESULTS.md),
  [docs/INDEPENDENT-VALIDATION.json](docs/INDEPENDENT-VALIDATION.json).
- **P1 payment safety:** PostgreSQL transactional reservation
  (UNIQUE(sender, idempotency_key)), concurrent races (8/32/100-client
  and multi-process in CI) exactly one winner, different-key/missing-key/expiration/rollback/
  connection-interruption/partition fail-closed tests in CI against real
  PostgreSQL, and verified settlement (`mark_settled_verified`: atomic
  row-locked transition only on ledger evidence matching the
  reservation exactly; the bare-hash helper is explicitly
  test-only). Staged recovery: plan and repair submission prove
  nothing — reissue eligibility requires fresh trustline/balance/
  authorization evidence re-read from the ledger. Simulation on one
  server — not production multi-server deployment.
- **P2 verification:** deterministic property-based tests (1,000 cases,
  reproducible seed), adversarial gate/recovery/settlement/receipt
  tests, fault injection (Horizon missing/timeout), replay/idempotency
  tests, 100-payment recovery simulation, receipt SHA-256 integrity
  with cross-language Rust/JS digest vector. CI also runs rustfmt,
  clippy (-D warnings) and rustdoc. Independent reviewer package:
  docs/INDEPENDENT-VALIDATION.md (threat model, assumptions, exact
  reproduce commands, expected results, limitations, production
  risks incl. async-replication data-loss window) and
  docs/VALIDATION.md and machine-readable
  docs/INDEPENDENT-VALIDATION.json — **no independent reviewer yet**.
  Latest operator-run results: JS suite: 573 pass / 0 fail / 31 skipped
  locally (PostgreSQL suites skip without a server; see
  TEST-RESULTS.md), Rust kernel 62/62 (57/57 at `f6191f9` is historical), fmt/clippy clean;
  PostgreSQL
  suites (JS 16/16 + Rust 15/15) run in CI against a real server
  (TEST-RESULTS.md). Reviewer package ready for an independent
  party — one command after clone + `npm ci`:
  `AEGIS_REVIEWER="<your name/handle>" npm run validate` (expected:
  judge:path 4/4 PASS, JS suite: 573 pass / 0 fail / 31 skipped,
  Rust 62 pass / 0 fail, exit 0, `validation-report.json` written);
  fill in docs/REVIEWER-RESULT-TEMPLATE.md and follow its
  publication checklist, pass or fail. Independent reviewer
  remains 0 until someone else publishes that result.
  Self-serve pilot kit: `npm run pilot` (docs/PILOT-KIT.md) — pilot
  count is still 0.
- **P3 ecosystem:** adapters in `src/integrations.mjs` — Stellar wallets
  (Freighter-style sign handoff), Soroban invocation descriptor, x402
  facilitator mapping plus a live testnet settle through the real
  OpenZeppelin Channels facilitator (exact v2, 0.1 USDC, ledger
  6443840, replay refused — docs/X402-LIVE-TESTNET-20261226.md;
  MPP remains mapping-only), PSP
  batch/webhook mapping, MCP server
  (`bin/aegis-mcp.mjs`). All unsigned handoffs; Praesidium never signs/submits.

Final competition hardening at anchor `646d028` (operator-run): durable
signing authorization registry (above), pilot onboarding with structured
feedback + operator-reported integration-time measurement (pilot 0, no
feedback or timing data yet — docs/PILOT-KIT.md), and an MPP/x402 audit
classifying both adapters mapping-only with fixture E2E composition
(simulation-only; no facilitator/peer interop claimed). Canonical
workflow: VALIDATE → PROTECT → RECOVER → VERIFY
(authorize/execute-handoff/monitor-reconcile are stages inside
PROTECT/RECOVER, not a second headline). Evidence numbers: JS suite:
573 pass / 0 fail / 31 skipped, Rust 62 pass / 0 fail, Rust↔JS parity
10,000 vectors, PostgreSQL races 8/32/100/200 clients in CI.

## Relation to the two submitted entries

GateCheck (BUIDL 55075) prevents; SettleBack (BUIDL 56196) recovers.
GateCheck + SettleBack = Stellar Praesidium, the combined Payment Assurance
Infrastructure above both.

## Honest limits

No customer pilot. No independent reviewer, validation, or security audit. Traction 0.
Final gate fails closed on missing sequence metadata (UNVERIFIED);
reissue is an explicit allowlist (unknown classes = manual review);
settlement is proven from the ledger, not by a bare hash alone;
the Rust Duplicate Guard has a PostgreSQL transactional store
(feature `postgres`) integration-tested in CI — multi-client
simulation on one server plus one operator-run physical two-VM
chaos PASS (run 51739053477, verdict 16/16; chassis/AZ anti-affinity not
guaranteed), not a production multi-server deployment.
Praesidium Execute is unsigned handoff only — Praesidium does not execute payments
itself. The unsigned authorization is in-process only; a file-backed signed authorization registered in the durable signing authorization registry
(pinned authorizer key, nonce + expiry) may be consumed exactly once
cross-process on one host/shared filesystem, not multi-host; a
PostgreSQL-backed signed authorization is shared across hosts
using the same PostgreSQL database, not proof of production HA;
a serialized token alone never authorizes signing; the
duplicate-signing burn is shared cross-process on one
host/shared filesystem via the lockfile burn registry
(`src/shared-registry.mjs`, fail-closed) when that registry is
supplied (file form, not multi-host); the PostgreSQL burn registry
is shared across hosts sharing one PostgreSQL database (form C
above), which is not production HA proof.
Out-of-band signing bypassing Praesidium cannot be prevented
(no custody). See CLAIMS.md, SECURITY.md and THREAT-MODEL.md.

## TOP5 upgrade (24 Dec 2026)
- **Assurance engine** (`src/assurance.mjs`): deterministic
  GO/RISKY/WILL_FAIL/UNVERIFIED, reason codes, evidence expiry,
  remediation; lifecycle state machine; **Monitor** (polling, not
  real-time, bounded backoff + checkpoints + alerts).
- **P0-A ledger-verified settlement** (`src/ledger-settlement.mjs`):
  settlement only from Horizon tx+operations bound to the reservation
  (hash/success/sender/dest/asset/amount/memo/op-index); forged,
  mismatched and ambiguous evidence rejected.
- **P0-B restart-resumable recovery** (`src/recovery-machine.mjs`):
  persisted hash-chained state; in-flight at restart → UNKNOWN,
  never auto-reissue; success only from ledger proof.
- **P0-C fork-proof hash chain** (`src/chain.mjs`,
  `src/hashchain-store.mjs`, Rust `pg_store::append_chain`): SQLite
  BEGIN IMMEDIATE + UNIQUE(prev_hash); PostgreSQL advisory lock +
  UNIQUE(prev_hash), 32-writer CI test. Standalone verifier
  `node bin/aegis-verify.mjs <file.json>` and browser portal
  `verify.html` (no trust in the app).
- **Real testnet, 5 scenarios** (`demo/testnet-demo.mjs`,
  `docs/TESTNET-EVIDENCE.json`): operator-signed outside the product
  with ephemeral testnet accounts; hashes verified on Horizon.
  Simulation parts labelled. Soroban anchor deployed on testnet: `docs/SOROBAN-ANCHOR.md` (contract `CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB`).
- **Simulator + dashboard**: 12 deterministic scenarios
  (`src/simulator12.mjs`), `index.html` judge path, `verify.html`.
- Docs: `docs/TOP5_GAP_ANALYSIS.md`, `docs/DEMO-SCRIPT.md`,
  `docs/SECURITY-TEST-RESULTS.md`, `docs/BENCHMARKS-TOP5.md`,
  `docs/RUST-JS-CONTRACT.md`. Honest limits unchanged: pilot 0, no
  independent reviewer/audit, traction 0/0, not production-ready,
  PG evidence is one-server CI simulation plus the two-VM chaos
  run 51739053477 (verdict 16/16, anti-affinity not guaranteed),
  not a production
  multi-server deployment.

## Distributed 2.0, Sentinel outcomes, Proof stages (25 Dec 2026)

- **Distributed 2.0** (`src/distributed2.mjs`,
  `node demo/distributed2-outcomes.mjs`): sweep of 180 fault runs
  (5 seeds × 3/5/7 nodes × 20/50 payouts × 6 scenarios) with a
  per-run invariant gate, not averages: RECOVERED 150, HELD_SAFE 30
  (stale-replica: promote nobody), VIOLATION 0; duplicate settlements
  0 (2,157 attempts prevented), lost 0/6,300, trace-audited
  consistency violations 0, reconciliation 500/500 with 0 dangerous
  false reissues. Deterministic single-host simulation, logical
  clock — not multi-host proof. Report:
  docs/DISTRIBUTED2-SENTINEL-OUTCOMES.md.
- **Sentinel outcomes** (`src/sentinel-outcomes.mjs`): labelled
  corpus, 180 cases (18 classes × 10 variants): **false ALLOW 0**,
  attack HOLD 90/90, unassessable held 40/40, benign ALLOW 50/50
  (false HOLD 0). A legitimate payroll burst after a quiet baseline
  ALLOWs via the dispersed-payroll shape exemption (many recipients,
  mostly baseline-known, amounts within baseline scale); the paired
  concentrated large-amount burst on identical timing still HOLDs.
  Residual risk: a burst mimicking the payroll shape inside the
  exemption caps is not velocity-HELD — the caps bound its scale vs
  baseline. The benchmark also caught
  and fixed a false HOLD: identical-amount regular payroll to many
  recipients now ALLOWs (metronome rule is destination-keyed);
  metronome payments to one destination still HOLD. Synthetic
  corpus, not field precision/recall (pilot 0).
- **Proof stages** (`verifyPublicVerificationPackageStaged[Async]`):
  8 named stages (structure → digest-seal → batch-commitment →
  merkle-proofs → receipts → anchor-relation → signatures →
  trust-anchor), each PASS/FAIL/UNKNOWN/SKIPPED/UNANCHORED. Without
  an expected root/digest from a trusted channel the result is
  `internally-consistent-only-unanchored`, never upgraded to trusted;
  sync verification never assumes Ed25519 signatures (UNKNOWN), the
  async verifier checks them cryptographically.
- **Negative auth** (`src/rest.mjs`, `test/negative-auth.test.mjs`):
  a present-but-invalid `apiKey` (empty/non-string) throws at
  construction instead of silently disabling auth; malformed,
  array-valued, wrong-scheme or smuggled tokens get 401 before body
  parsing; body cap counts bytes. Still a shared-secret check, not
  production auth — put a real gateway in front.
- **Fail-closed fixes from this pass**: fencing restore can no
  longer resurrect a fenced writer via an equal-token snapshot;
  duplicate node ids cannot inflate quorum/fencing acks (acks count
  only from distinct reachable voters); a ledger payment with a
  missing/unknown success flag is neither settled nor proven-missing
  (never reissued); ahead-of-committed replicas and future-dated
  primary heartbeats block promotion.
- **Claim consistency** (`src/claim-consistency.mjs`): README,
  CLAIMS, TEST-RESULTS and the competitive doc must carry identical
  JS headline counts and the honest limits (pilot 0, no independent
  reviewer, not production-ready); drift or a positive upgrade
  claim fails the test suite.
- Benchmarks refreshed from an actual run incl. Sentinel 2.0 batch,
  outcomes corpus, staged package verification and the Distributed
  2.0 sweep: docs/BENCHMARKS-V2.md (local decision cost on a shared
  VM, not capacity or an SLO).
- Critical-path benchmarks (P2, 25 Dec 2026): one command,
  `npm run bench -- --write`, regenerates docs/BENCHMARKS.md with
  p50/p95/p99 + throughput for validate, duplicate-guard reserve,
  signing gate, signed certificate, approval/policy, persistent
  recovery, dual-Horizon corroboration (fake fetch), REST reserve
  (handler-only) and evidence verify — environment (Node/CPU/OS/
  commit/timestamp) recorded, operator-run, synthetic fixtures.
  `npm run bench:check` enforces loose p95 regression ceilings in
  the manual/weekly Performance workflow only, never on main CI.
  The live demo (index.html) opens with the same story as a
  60-second Validate → Execute → Recover → Verify flow computed by
  the production engine in the browser.

## Eight questions (submission summary, Fase 6–11)

1. **What problem?** Sending a Stellar payment is easy; knowing it
   landed exactly once is not. Missing trustlines, drained balances,
   moved sequences and lost responses turn retries into double-pays
   or abandoned payouts.
2. **Who is it for?** Operators paying many recipients on Stellar —
   remittance, payroll, marketplace payouts — who sign with their own
   keys and need assurance around, not custody of, their payments.
3. **How does it work?** Validate (GO/RISKY/WILL_FAIL/UNVERIFIED from
   fresh evidence) → reserve against `(sender, idempotency_key)` →
   final gate binds reservations + XDR bytes + sequences → operator
   signs outside Praesidium → Monitor/Recover with explicit UNKNOWN
   (never reissue) → settlement proven only from ledger evidence
   bound to the reservation → hash-chained receipt anyone can verify.
4. **Why Stellar?** Cheap, fast, final payments with issued assets and
   trustlines are exactly where preflight + recovery matter; Horizon
   gives the public ledger evidence settlement proof is built on.
5. **What is proven?** 10,000 shared Rust↔JS parity vectors
   (differential, CI-gated); verified-settlement-only production path;
   PostgreSQL races 8/32/100/200 clients exactly-one-winner (one
   server simulation); 10-scenario real testnet demo with every
   proven settlement reservation-bound (`docs/TESTNET-EVIDENCE-10.json`);
   independent verifier with VERIFIED/INVALID/INCOMPLETE/EXPIRED/
   UNVERIFIED. See TEST-RESULTS.md for exact numbers.
6. **How do I verify without trusting you?** Run the suites, run
   `node bin/aegis-verify.mjs docs/sample-evidence-bundle.json
   --network testnet`, open `verify.html`, tamper one character, and
   check every testnet hash on Horizon/stellar.expert. An internal
   receipt is not proof of payment — the ledger transaction is.
7. **What are the limits?** Pilot 0, no independent reviewer or
   security audit, traction 0/0, not production-ready. Production high availability does not exist yet: an automated failover controller with fencing epoch/quorum/split-brain protection is implemented and tested in-process plus a durable PostgreSQL fencing authority in CI, but there is no real multi-host orchestrator deployment, so production promotion remains an operator/orchestrator responsibility and the two-VM chaos evidence is not HA. Pilot 0, independent reviewer 0, security audit 0. PostgreSQL
   evidence is CI multi-client races on one server plus one
   operator-run physical two-VM chaos PASS (run 51739053477,
   verdict 16/16;
   chassis/AZ anti-affinity not guaranteed), not a production
   multi-server deployment. Unsigned authorization is in-process
   only; file-backed signed authorization in the durable signing authorization
   registry (pinned authorizer key) is consumable exactly once
   cross-process on one host/shared filesystem, not multi-host; a
   serialized token alone never authorizes signing;
   the duplicate-signing burn is shared cross-process on one
   host/shared filesystem when the locked file registry is supplied,
   not multi-host; the PostgreSQL-backed signed authorization and PostgreSQL burn registry are shared across hosts using the same PostgreSQL database (form C), which is not proof of production HA. Dual-Horizon corroboration: two distinct-origin
   sources must agree exactly, disagreement is UNKNOWN/UNVERIFIED,
   no single-source fallback, it corroborates the indexer view not
   consensus, tests use mock sources, live dual-source run recorded
   operator-run (docs/DUAL-HORIZON-LIVE-20261225.md:
   testnet SDF+Tatum, mainnet SDF+LOBSTR+Tatum agree; disagreement/
   unavailable fault injections fail closed UNKNOWN). Out-of-band signing cannot be prevented (no custody).
8. **What is next?** One independent reviewer reproduction and one
   operator pilot on a real failed payout, published either way;
   then production multi-host deployment evidence.

## Fase 6–11 hardening (historical; parity since extended to 10,000, Soroban anchor deployed — see TEST-RESULTS ELITE)

- **Fase 6 parity:** `test-vectors/parity-vectors.json` — 1,200
  deterministic cases (verdict/reservation/gate/settlement/recovery/
  idempotency/receipt/hashchain ×150) from an independent spec
  oracle; identical vectors run in JS and Rust, disagreement fails CI
  (`parity-differential` job). Fixes found: JS guard malformed-payout
  rejection, JS receipt closed vocabularies, gate structural rule.
- **Fase 7 verifier:** `src/verifier.mjs` + CLI + portal statuses
  VERIFIED/INVALID/INCOMPLETE/EXPIRED/UNVERIFIED, head/binding/ledger
  refs/network, duplicate/missing/tamper/replay; downloadable
  `docs/sample-receipt.json` + `docs/sample-evidence-bundle.json`.
- **Fase 8 testnet:** 10 scenarios, new evidence file, all proven
  settlements reservation-bound with evidence digest; real vs
  simulation vs fault-injection labelled, no mocks.
- **Fase 9 dashboard:** `index.html`/`verify.html`/`evidence.html`
  import the production engine as ES modules; simulator outcomes
  computed live, never hardcoded.
- **Fase 10 testing:** JS/Rust/PostgreSQL/parity/property/fuzz/
  adversarial/race/crash/audit/CodeQL/clean-clone — TEST-RESULTS.md.
- **Fase 11 package:** this README, ARCHITECTURE/SECURITY/
  THREAT-MODEL/CLAIMS/TEST-RESULTS, `docs/INDEPENDENT-VALIDATION.md`,
  `docs/BUIDL-DRAFT.md` (draft only — not submitted),
  `docs/DEMO-INSTRUCTIONS.md`. Video held by Zul.
