# Security — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 7bc9f5d
timestamp: 2026-12-25T20:40:00Z
reproduction: npm ci && npm run judge:path && npm test && node scripts/docs-consistency.mjs
result: synchronized to anchor 7bc9f5d; JS 611 pass / 0 fail / 31 skipped operator-run; no security audit, pilot 0, independent reviewer 0
validation: operator-run
-->

**Payment Assurance Infrastructure — Secure Every Payment. Recover Every Failure.**

GateCheck + SettleBack = Stellar Praesidium. Praesidium Validate (GateCheck
engine) → Praesidium Execute (unsigned handoff) → Praesidium Recover
(SettleBack engine) → Praesidium Verify (cryptographic evidence).

> GateCheck and SettleBack are historical engine names, not separate active
> products. The one product is Stellar Praesidium — PROTECT → RECOVER →
> VERIFY, with validation as the first step inside Protect.


Status, stated plainly (synchronized 26 Dec 2026 to `7bc9f5d`):
**no security audit, no independent reviewer, no independent
validation, customer pilot 0, traction 0, not production-ready.**
Production high availability does not exist yet: an automated failover controller (fencing epoch, quorum, split-brain protection) is tested in-process plus a durable PostgreSQL fencing authority in CI, but no real multi-host orchestrator deployment exists, so production promotion remains an operator/orchestrator responsibility and the two-VM chaos evidence is not HA. Pilot 0, independent reviewer 0, security audit 0.

**Evidence environments — never conflated.** Each result below is
labelled with the environment that produced it; evidence from one
environment is never presented as evidence from another.

| Environment | What it proves | Examples |
|---|---|---|
| In-process | Logic/durability on one VM (SQLite, child-process SIGKILL) | judge-ready-9 crash/restore, in-process concurrency ladder 1/8/32/100/200, benchmark |
| PostgreSQL CI | Concurrency/failover against real PostgreSQL in GitHub Actions | PostgreSQL multi-process races 8/32/100/200 clients, multihost chaos, two-VM physical chaos |
| Simulation | Behaviour under injected faults/fixtures, labelled SIMULATION | simulated disk-full ENOSPC (simulation, not physical disk validation), demo:60-7, operator pilot sim, MPP fixtures |
| Testnet | Real Stellar testnet execution/ledger evidence | operator:100, SDP 7.2.0 ledger 6434451, x402 settle ledger 6443840, Soroban anchor |

Concurrency evidence is reported separately by environment and the
two results are not interchangeable: the in-process ladder
(1/8/32/100/200 identical instructions, exactly one winner) proves
exactly-one-winner inside a single process, while the PostgreSQL
multi-process races (8/32/100/200 clients in CI) prove it across
processes against a real PostgreSQL `UNIQUE(sender,
idempotency_key)` arbiter. Neither substitutes for the other.

Failure-scenario PASS values are computed from actual results (record
counts, hash-chain verification, duplicate/lost counters) — never set
manually. A tampered or truncated restore fails verification.

Current tested surfaces include the P0 authenticated surfaces
(Ed25519-signed proof certificates, authenticated approval/policy,
persistent recovery autopilot), the P1 surfaces (dual-Horizon
corroboration, shared signing-burn registry, REST tenant isolation,
Idempotency-Key enforcement), the P2 critical-path benchmarks and
60-second demo flow (operator-run, synthetic fixtures — not a
production SLO), the operator key rotation/revocation registry
(`src/operator-key-registry.mjs`, append-only hash-chained, pinned
admin key, proof of possession; operator-run ceremony drill with
ephemeral keys run 25 Dec 2026, not a production ceremony), and one
physical two-VM chaos PASS (run 51739053477, verdict 16/16, limits
below). An earlier historical checkpoint (`5529e69`, 25 Dec 2026)
added the durable signing authorization registry and the pilot
feedback/timing kit (pilot 0, no data yet); since then x402 has a
live testnet facilitator settle (OpenZeppelin Channels, ledger
6443840, 26 Dec 2026), while MPP remains mapping-only (fixture E2E
is simulation-only, no wire protocol/facilitator/peer interop
claimed). Operator-run at the current anchor `7bc9f5d`: JS suite:
611 pass / 0 fail / 31 skipped, Rust 62/0, judge:path 4/4, judge
8 PASS / 1 UNVERIFIED / 0 FAIL (TEST-RESULTS.md; the earlier
clean-clone run at `2c23fd5` was 336/0/18 and is recorded there as
history). This document describes the security design and its
tested controls so a reviewer can attack it; it is not an audit
result. See [CLAIMS.md](CLAIMS.md) for every claim mapped to evidence
and its limit, [THREAT-MODEL.md](THREAT-MODEL.md) for adversaries and
residual risk, and [docs/INDEPENDENT-VALIDATION.md](docs/INDEPENDENT-VALIDATION.md)
(+ machine-readable [docs/INDEPENDENT-VALIDATION.json](docs/INDEPENDENT-VALIDATION.json))
to reproduce everything without our help.

## Core invariants

1. **No custody, no keys, no signing, no submission.** Praesidium emits
   unsigned XDR and verdicts. The operator's human signer / wallet,
   outside Praesidium, signs and submits. Secret-shaped values (`S...`)
   are refused at every input surface (SDK, REST, MCP).
2. **Fail closed.** Missing, stale, ambiguous or contradictory
   evidence produces DRAFT — DO NOT SIGN, manual review, or UNKNOWN —
   never a default pass. An empty plan is never READY.
3. **Exactly once per `(sender, idempotency_key)`.** A payout must
   hold an anti-duplicate reservation before it can reach a signer;
   settled records can never be released.
4. **Uncertain is never confirmed.** A submitted payout whose outcome
   is not proven from the ledger stays SUBMITTED / PENDING / UNKNOWN
   and is never reissued. See "Recovery states" below.
5. **The envelope is what gets signed.** The final gate binds the
   XDR bytes to the validated plan; metadata alone never authorizes
   signing. See "Signing security" below.

## Signing security

Implemented in `src/signing-gate.mjs`, enforced by
`verifyBeforeSigning` (`src/engines/planner.mjs`) and consumed by
the wallet adapter (`src/integrations.mjs`). Adversarial tests:
`test/signing-and-recovery-states.test.mjs`.

### XDR binding (tamper after validation is rejected)

Before any READY verdict, every XDR-carrying step is parsed and
bound field-for-field to the plan metadata under a **pinned network
passphrase** (gate default: PUBLIC; a testnet plan never passes a
mainnet gate, and relabeling the plan's passphrase field does not
help — the binding is recomputed under the pin):

| Field | Binding |
|---|---|
| Network | plan passphrase must equal the caller-pinned expected passphrase |
| Account | envelope source == step signer (G... account); every payout sender == signer; operation sources == signer |
| Sequence | envelope sequence == `sequenceUsed + 1`, and `sequenceUsed` must be fresh against the live account sequence (consecutive per signer) |
| Operations | every envelope operation is claimed by step metadata, in order: payment / createClaimableBalance / changeTrust only — any other type (accountMerge, setOptions, manageData, …) is refused as smuggled value/authority |
| Destination / claimant | exact match with the planned payout |
| Asset | exact code+issuer label match (native normalized) |
| Amount | exact stroop equality, positive |
| Memo | exact match; >28-byte expected memo refused (no silent truncation); non-text memo types refused |
| Fee | total fee within [100, `maxFeePerOpStroops`] per operation (default cap 100 = exactly what `buildUnsigned` emits; a higher cap is an explicit operator decision) |
| Timebounds | `maxTime` required and unexpired; `minTime` not in the future |
| Envelope form | already-signed envelopes and fee-bump envelopes are never fresh handoffs; unparseable XDR fails closed |
| Duplicates in plan | identical envelope twice, or same signer+sequence twice, refused |

### Reservation binding

Every payout must be held by exactly one supplied `reservationId`,
still `reserved` (not settled, not expired, not unknown, not
supplied twice), whose recorded payout matches destination, asset,
exact amount, memo, **sender and idempotency key exactly in both
directions** — absence is not a wildcard. No guard, no reservation,
or a reservation from another plan: DO NOT SIGN.

### One-time signing authorization (no gate bypass, no duplicate signing)

A passed gate issues a **one-time signing authorization** registered
by object identity in the gate's process (`issueSigningAuthorization`
/ `consumeSigningAuthorization`). The wallet adapter signs only when
consuming a live authorization for that exact envelope under the
wallet's pinned network:

- a forged `{ok: true}` verdict is refused;
- a JSON-serialized copy of a real verdict is refused (a serialized
  token alone never authorizes signing anywhere; cross-process
  consumption requires the file-backed signed authorization registered in the
  durable signing authorization registry with a pinned authorizer
  key, one host/shared filesystem, not multi-host; the
  PostgreSQL-backed form is shared across hosts using the same
  PostgreSQL database, not proof of production HA);
- an envelope tampered or substituted after validation is refused
  (its hash is not in the authorization);
- consumption burns the exact envelope (network + XDR hash) for the
  life of the process **before** the wallet is called: duplicate
  signing is refused even if the gate is re-run and a fresh
  authorization issued, and concurrent duplicate attempts yield
  exactly one signing;
- if the wallet call fails after consumption, the envelope stays
  burned (fail closed). Rebuild with a fresh sequence/reservation
  instead of re-signing the same bytes.

Honest limits (signing boundary): the unsigned authorization is
in-process only — object identity in the gate's process. A file-backed signed authorization (pinned authorizer key, nonce + expiry) registered in
the durable signing authorization registry
(`FileSigningAuthorizationRegistry`, `src/shared-registry.mjs`) may be
consumed exactly once cross-process on one host/shared filesystem,
not multi-host (the PostgreSQL-backed signed authorization is
shared across hosts using the same PostgreSQL database, not
proof of production HA); consumption is recorded under the cross-process lock
before the wallet call, replay/expiry/revocation/corruption fail
closed, and a serialized token alone never authorizes signing
anywhere. The envelope **burn** is
shared cross-process on one host / shared filesystem when the P1
shared registry (`src/shared-registry.mjs`,
`FileSigningBurnRegistry`) is supplied: the burn is recorded under
a cross-process file lock (atomic O_EXCL + rename, not NFS) before
the wallet call, so a second process on that host refuses the same
envelope, and a registry conflict or failure refuses signing
(fail closed). Without a supplied registry the burn scope is the
single process. The file registry is not multi-host; the
PostgreSQL burn/authorization registries are shared across hosts
sharing one PostgreSQL database (form C above), with database
outage failing closed — still not production HA proof. Neither mechanism can stop an operator
who signs the same envelope directly in a wallet, bypassing
Praesidium entirely. Stellar sequence numbers make
the second submission fail on-chain once the first lands, but Praesidium
cannot prevent out-of-band signing; no custody means no such power.
The Rust kernel does not parse XDR (zero-dependency decision core):
it decides reservation/sequence/structure, and the JS transport
layer binds envelope bytes. A Rust-only consumer must not sign on a
kernel verdict alone — run the JS XDR binding (or an equivalent)
first. That boundary is deliberate and stated here so it is not
discovered by accident.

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

## Recovery states

Explicit submission states (`src/engines/submission-state.mjs`, Rust
mirror `rust/src/submission.rs`, identical semantics, tested both
sides): `NOT_SUBMITTED`, `SUBMITTED`, `PENDING`, `CONFIRMED`,
`FAILED`, `UNKNOWN`.

| State | Meaning | Terminal | Safe action |
|---|---|---|---|
| NOT_SUBMITTED | no submission attempt recorded | no | submit, only through reservation + final gate |
| SUBMITTED | handed to network/submitter, outcome unchecked | no | look up; never reissue |
| PENDING | not in ledger yet, timebounds alive — may still land | no | wait / look up; never reissue |
| CONFIRMED | ledger proof: successful tx + (when a payout is bound) exactly matching payment operation, bound index when ambiguous | yes | reconcile; never reissue |
| FAILED | ledger proof: included unsuccessful, or timebounds expired with no record (can never land) | yes | plan recovery/reissue through Duplicate Guard + final gate |
| UNKNOWN | evidence missing/stale/contradictory/ambiguous (lookup error, no timebound knowledge, hash mismatch, successful tx whose payout op is unproven) | no | investigate, escalate; never reissue |

Rules enforced by classifier + tracker: uncertain evidence never
becomes CONFIRMED or FAILED; CONFIRMED/FAILED are sticky and require
evidence-gated transitions (a bare observation cannot confirm);
duplicate submission is refused; a submitted payout can never return
to NOT_SUBMITTED. The staged repair machine (diagnosed → repair
required → proposed → executed by operator → verified → reissue
eligible → proposed → settlement verified) sits on top of FAILED:
a plan or a submitted repair proves nothing, reissue eligibility
requires fresh trustline/balance/authorization evidence re-read from
the ledger, and unknown failure classes escalate to manual review
(reissue is an explicit allowlist).

## Duplicate prevention

Hard identity is `(sender, idempotency_key)`. In-memory and
single-host file stores are reference backends; the shared-host
arbiter is PostgreSQL `UNIQUE(sender, idempotency_key)`
(`rust/src/pg_store.rs`, feature `postgres`), integration-tested in
CI against a real server (8/32/100-client and multi-process races produce exactly one
winner; verified settlement is an atomic row-locked transition on
exact ledger evidence; the bare-hash settle helper is test-only).
Physical multi-host evidence (25 Dec 2026): one operator-run
two-VM chaos dispatch, GitHub Actions run
[51739053477](https://github.com/mohamad824/stellar-praesidium/actions/runs/51739053477)
at `1ccd33f`, verdict PASS 16/16, standby 63/63, duplicate=0,
lostAcked=0/18, lostSyncAcked=0/10, 3 partition cycles, fencing
epoch 1→2 (strengthened over run 51722520659, 13/13),
timeline 1→2, distinct boot_ids and egress IPs, PostgreSQL 16.16 on
both runners (docs/TWO-RUNNER-CHAOS-20261225.md). Honest limits:
GitHub does not guarantee chassis/AZ anti-affinity for the two
runner VMs; one dispatch is not a production multi-server
deployment and not partition/failover proof for an operator's own
hosts; an async-replication failover can still lose a committed
reservation (see docs/INDEPENDENT-VALIDATION.md §9). Without a stable idempotency
key, attribute similarity is a warning requiring recorded operator
confirmation, never a hard block — legitimate recurring payouts must
not be permanently blocked, and similarity cannot prove duplication.

## Evidence integrity

Praesidium Verify receipts bind verdict, gate, recovery and reconciliation
with canonical serialization + SHA-256 integrity and a replay
registry (including a cross-language Rust/JS digest vector). A
digest seal is tamper-evidence, not authorship. Authorship, where
claimed, is the P0 Ed25519 surface (`src/operator-auth.mjs`):
proof certificates are issued only signed (unsigned issuance is
refused) and verify only against a pinned trusted issuer key with
expiry — a digest-recompute forgery is INVALID; approvals are
signed, bound to one subject fingerprint + policy digest, expiring,
and replay-checked across restarts (`FileApprovalReplayRegistry`,
shared under the P1 file lock); signed policies verify against
pinned signers and fail closed, with no fallback to an unverified
policy body. In `deploymentMode: 'multi-operator'` a signed policy
is mandatory and, when approvals are required, so is a persistent
approval replay registry — a plain policy, a missing registry, or
an in-memory registry is refused (fail-closed), in both
`evaluateFirewall` and `evaluatePolicy`; each requirement can also
be enabled individually (`requireSignedPolicy`,
`requirePersistentApprovalReplayRegistry`). `'strict'` is an alias
for `'multi-operator'`; `PRAESIDIUM_DEPLOYMENT_MODE`,
`PRAESIDIUM_STRICT_DEFAULT=1` (strict by default), and
`requireExplicitDeploymentMode` /
`PRAESIDIUM_REQUIRE_EXPLICIT_DEPLOYMENT_MODE=1` (unconfigured =
DENY) make the weak configuration impossible to enter silently;
permissive single-operator/plain-policy evaluations always carry
structured high-severity warnings. Strict mode is opt-in, not
automatic: with nothing configured the actual default is permissive
`single-operator` (local/demo, warned); production deployments must
configure `deploymentMode: 'multi-operator'`/`'strict'` (or the env
equivalents) explicitly, and declaring production
(`PRAESIDIUM_PRODUCTION=1` or `NODE_ENV=production`) makes REST
startup refuse anything else. Multi-operator approval evaluation
additionally requires a PostgreSQL-shared replay registry (file =
one host only, refused), and production REST requires a
PostgreSQL-shared guard (file/SQLite/memory refused at startup).
Shared PostgreSQL is not proof of production HA. PostgreSQL registry paths fail closed
when the database is unavailable — there is no silent fallback to
in-memory or file registries; file registries are single-host only
(`shared: false`), PostgreSQL registries are shared across hosts
sharing one database (`shared: true`, scope `postgres-shared`). All security registries have
PostgreSQL shared-storage backends
(`src/stores/postgres-registries.mjs`); file registries are
single-host only (`shared: false`) and must not be used multi-host. Policy-signer keys
have the same lifecycle semantics as receipt issuers: pinned-entry
validity window (`validFromMs`/`validUntilMs`, judged at issuance)
and revocation (`revokedAtMs`, judged at verification), plus
rotation/revocation/compromise windows in the operator key
registry under role `policy-signer`. Closed gaps vs remaining
risks: docs/SECURITY-GAP-ANALYSIS.md. Operator private keys live outside the repo (env or
explicit argument, never logged, no default key); public keys must
be pinned out-of-band. Key lifecycle is the operator key
rotation/revocation registry (`src/operator-key-registry.mjs`,
`test/operator-key-rotation.test.mjs`, 8 tests): an append-only
hash-chained event log signed by a pinned registry admin key,
covering certificate issuers and evidence-registry authorizers.
Register/rotate require proof of possession by the new key;
rotation preserves pre-rotation documents and refuses
post-rotation use of the old key; revocation refuses documents
from the compromise window (fully retroactive when the window is
unknown); tampered or unpinned registries fail closed. Limits:
document timestamps are issuer-asserted, so a compromised key can
backdate into its trusted window — revocation bounds exposure, it
does not erase it; the registry admin key is the root of trust and
needs cold custody; the registry does not itself call the on-chain
`rotate_authorizer` (record that contract call in the same
ceremony); operator-run ceremony drill with ephemeral keys run
25 Dec 2026 (19/19, testnet-anchored;
docs/KEY-ROTATION-CEREMONY-20261225.md) — mechanism + drill,
not a production ceremony, operator-run. The P0 persistent recovery autopilot
(`src/persistent-recovery.mjs`) keeps an atomic, hash-chained state
file: after a restart, pending cases resume UNKNOWN/WAIT_NO_RETRY
with no reissue path, and tampering with the state file fails
closed. It is single-writer; multi-process recovery belongs in the
PostgreSQL repository.
Settlement is proven from the ledger (successful tx + exactly
matching operation + bound index + exact memo), never from a bare
hash or an operator/facilitator claim. In dual-Horizon mode
(`src/dual-horizon.mjs`) the same evidence must agree exactly
across ≥2 distinct-origin Horizon sources; any disagreement is
UNKNOWN/UNVERIFIED, the favourable source is never picked, and
there is no silent single-source fallback. That corroborates the
indexer view — two Horizons read the same ledger, so it is not a
second consensus/SCP proof; the dual-source tests use mock
sources, live dual-source run recorded operator-run
(docs/DUAL-HORIZON-LIVE-20261225.md, read-only, fault injections
labelled). Evidence proves what
was decided and bound, not that a payment settled.

## Surfaces

- SDK (`src/index.mjs`), CLI (`bin/praesidium.mjs`), MCP stdio
  (`bin/praesidium-mcp.mjs`, read/decision tools only), REST
  (`src/rest.mjs`, decision/read only — there is deliberately no
  sign/submit route; secret-shaped body values refused; invalid
  keys are refused before body parse). REST authentication is a
  shared-secret bearer check, optionally per tenant: tenant mode
  gives each tenant its own key, isolated Duplicate Guard state,
  and its own rate-limit bucket (per-tenant 429), and
  `POST /v1/reserve` requires an `Idempotency-Key` (same key +
  same payload replays the original result; same key + different
  payload is 409; idempotency records are in-memory, with the
  guard as the post-restart backstop). This is still not
  production auth — put a real gateway in front.
- Benchmarks/demo (P2): `npm run bench` measures critical paths
  (validate, reserve race, signing gate, signed certificate,
  approval/policy, persistent recovery, dual-Horizon logic, REST
  reserve handler, evidence verify) with p50/p95/p99 on synthetic
  fixtures in one process, and the demo page runs a 60-second
  Validate → Execute → Recover → Verify live-engine flow. Neither
  is a security control, a capacity claim, or an SLO.
- Adapters (wallet, Soroban descriptor, x402, PSP) are unsigned
  handoffs. A facilitator/PSP success claim is not ledger proof.

## Reporting a vulnerability

There is no bug bounty and no security contact SLA — stated plainly
rather than implied. Report via a GitHub issue on
`mohamad824/stellar-praesidium` (or privately to the maintainer if the
issue would expose live funds). Include the exact commit, a
reproduction, and the invariant you believe is broken. A failed
reproduction of our own claims is as valuable as a vulnerability:
publish it with commands and outputs.

## TOP5 security notes
See docs/SECURITY-TEST-RESULTS.md: confirmed/fixed defects, attack
coverage, residual risks, untested areas. No custody/keys/auto-sign
in product; testnet demo keys are ephemeral, operator-side, never
committed.

## Fase 6–11 security notes
- Differential parity (1,200 vectors then; 10,000 deterministic
  cases now, CI floor 10,000) caught and fixed JS/Rust
  disagreements: malformed payouts now rejected by the JS guard;
  JS receipt verification enforces the same closed vocabularies,
  PROPOSED/EXECUTED binding and idempotency-conflict rules as Rust.
- Verifier fails closed: tamper/duplicate/replay/network/head
  mismatch = INVALID; truncation/missing fields = INCOMPLETE; stale
  evidence = EXPIRED; unrecognized input = UNVERIFIED. No status
  claims an internal receipt is proof of payment.
- Pure-JS SHA-256/StrKey are parity-tested against node:crypto and
  the official Stellar SDK; the SDK remains the XDR transport.
