# Security — Stellar Praesidium

**Payment Assurance Infrastructure — Secure Every Payment. Recover Every Failure.**

GateCheck + SettleBack = Stellar Praesidium. Praesidium Validate (GateCheck
engine) → Praesidium Execute (unsigned handoff) → Praesidium Recover
(SettleBack engine) → Praesidium Verify (cryptographic evidence).

Status, stated plainly (24 Dec 2026): **no security audit, no
independent reviewer, no independent validation, customer pilot 0,
traction 0.** This document describes the security design and its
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
- a JSON-serialized copy of a real verdict is refused (a signer in
  another process must re-run the gate there — a serialized verdict
  alone never authorizes signing anywhere);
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

Honest limits: the burn registry is in-process — it cannot stop an
operator who signs the same envelope in a second process or directly
in a wallet, bypassing Praesidium entirely. Stellar sequence numbers make
the second submission fail on-chain once the first lands, but Praesidium
cannot prevent out-of-band signing; no custody means no such power.
The Rust kernel does not parse XDR (zero-dependency decision core):
it decides reservation/sequence/structure, and the JS transport
layer binds envelope bytes. A Rust-only consumer must not sign on a
kernel verdict alone — run the JS XDR binding (or an equivalent)
first. That boundary is deliberate and stated here so it is not
discovered by accident.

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
Honest limit: multi-client simulation against one server — not
production multi-server deployment, not physical partition/failover,
and an async-replication failover can lose a committed reservation
(see docs/INDEPENDENT-VALIDATION.md §9). Without a stable idempotency
key, attribute similarity is a warning requiring recorded operator
confirmation, never a hard block — legitimate recurring payouts must
not be permanently blocked, and similarity cannot prove duplication.

## Evidence integrity

Praesidium Verify receipts bind verdict, gate, recovery and reconciliation
with canonical serialization + SHA-256 integrity and a replay
registry (including a cross-language Rust/JS digest vector).
Settlement is proven from the ledger (successful tx + exactly
matching operation + bound index + exact memo), never from a bare
hash or an operator/facilitator claim. Evidence proves what was
decided and bound, not that a payment settled.

## Surfaces

- SDK (`src/index.mjs`), CLI (`bin/aegis.mjs`), MCP stdio
  (`bin/aegis-mcp.mjs`, read/decision tools only), REST
  (`src/rest.mjs`, decision/read only — there is deliberately no
  sign/submit route; secret-shaped body values refused; optional
  bearer check is a minimal shared secret, not production auth: put
  a real gateway in front).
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
- Differential parity (1,200 vectors) caught and fixed JS/Rust
  disagreements: malformed payouts now rejected by the JS guard;
  JS receipt verification enforces the same closed vocabularies,
  PROPOSED/EXECUTED binding and idempotency-conflict rules as Rust.
- Verifier fails closed: tamper/duplicate/replay/network/head
  mismatch = INVALID; truncation/missing fields = INCOMPLETE; stale
  evidence = EXPIRED; unrecognized input = UNVERIFIED. No status
  claims an internal receipt is proof of payment.
- Pure-JS SHA-256/StrKey are parity-tested against node:crypto and
  the official Stellar SDK; the SDK remains the XDR transport.
