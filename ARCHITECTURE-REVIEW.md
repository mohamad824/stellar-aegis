# Architecture Review — Stellar Praesidium (25 Dec 2026, base `f63df66`)

> **HISTORICAL — superseded snapshot** (base `f63df66`). Statements below describe that stage only and are not current claims; current signing scope is A/B/C in SECURITY.md and current counts are in TEST-RESULTS.md.

Review of the architecture as built. Design description lives in
ARCHITECTURE.md; this document judges it. Status throughout: pilot 0,
independent reviewer 0, no security audit, not production-ready.

## Shape

```
operator / SDP / wallet / x402 facilitator
  -> Validate   GateCheck preflight GO/RISKY/WILL FAIL + unsigned repair
  -> Execute    Duplicate Guard reservation + final gate
                (verifyBeforeSigning) -> one-time signing authorization
                -> human signer OUTSIDE Praesidium signs + submits
  -> Recover    monitor states (UNKNOWN held), diagnose, staged repair
                verification, unsigned recovery plan, reconcile
  -> Verify     receipt + hash chain + bundle verifier + certificate
Signature layer (src/top5.mjs): intent inspection/fingerprint,
pre-signing decision, Payment Firewall, Recovery Autopilot,
Proof-of-Payment Certificate, threat detection, multi-node simulation.
```

Two implementations of the decision core: Rust kernel
(`rust/src/`, authoritative, zero mandatory dependencies) and JS
transport/mirrors (`src/`, Horizon + XDR via `@stellar/stellar-sdk`).
Shared stores: in-memory, file, SQLite reference, PostgreSQL
transactional (`UNIQUE(sender, idempotency_key)` arbiter).

## What is sound

1. **No custody by construction.** No signing/submission code path;
   secret-shaped input refused at SDK/REST/MCP surfaces. The most
   dangerous capability simply does not exist to be exploited.
2. **Fail-closed seams.** Missing/stale/ambiguous evidence yields
   DRAFT — DO NOT SIGN, HOLD, or UNKNOWN at every layer (gate,
   firewall, autopilot, verifier). UNKNOWN is a first-class state and
   is never reissued — the correct answer to the double-pay trap.
3. **Envelope binding, not metadata trust.** The final gate parses
   XDR and binds it field-for-field to the validated plan under a
   pinned passphrase; the firewall/inspector compare the envelope
   against declared intent. Substitution is caught where it happens.
4. **Exactly-once anchored in the database**, not in application
   locks: the PostgreSQL unique constraint is the arbiter, races are
   tested at 8/32/100 clients in CI.
5. **Evidence designed for third parties**: canonical serialization,
   length-prefixed digests, replay registry, hash chain with anchored
   head, cross-language digest vectors, standalone verifiers
   (JS/Rust/Python/browser). Verification does not require trusting
   the operator's dashboard.
6. **Parity discipline**: 1,200 shared Rust↔JS vectors with a CI
   differential job and drift check on the generator.

## Weaknesses and tensions

1. **Dual-implementation cost.** Every decision rule exists twice
   (Rust + JS mirror). Parity vectors mitigate disagreement but the
   maintenance tax is permanent, and the newest signature layer
   (`src/top5.mjs`: firewall/autopilot/certificate) is JS-first with
   only partial Rust parity (`rust/tests/top5_parity.rs`). Until the
   kernel owns those decisions, "Rust is authoritative" is true for
   the core loop and aspirational for the signature layer.
2. **In-process authorization.** The one-time signing authorization
   and duplicate-signing burn live in one process's memory. Correct
   for a library, but a multi-process operator must re-run the gate
   per process; nothing prevents out-of-band signing (by design — no
   custody — but it bounds the guarantee).
3. **Horizon trust.** Ledger evidence, sequence freshness and
   settlement proof all read from one Horizon view. Freshness is
   bounded and errors fail closed, but a lying/lagging Horizon can
   still mislead diagnosis; independent-mirror cross-checking is
   operator policy, not built in.
4. **Autopilot state is in-memory.** `RecoveryAutopilot` cases live
   in a `Map`; restart loses tracked cases (the persisted
   `RecoveryMachine`/PostgreSQL recovery repository cover the older
   recovery path, not yet the autopilot). A crash during UNKNOWN is
   exactly when state matters most.
5. **Approvals and policies are unauthenticated values.** Firewall
   approvals are bare strings in a `Set`; policy objects carry no
   signature, version, or provenance. Fine inside one trusted
   process; not a control boundary between mutually distrusting
   parties.
6. **REST surface is reference-grade**: shared bearer token, no rate
   limiting (documented in THREAT-MODEL.md T12). Must sit behind a
   real gateway; the architecture does not yet include one.
7. **Store sprawl.** Memory/file/SQLite/PostgreSQL backends multiply
   the exactly-once proof burden; only PostgreSQL carries the
   transactional guarantee, the others are single-host by nature and
   must never be mistaken for shared-state deployments.
8. **Certificate semantics.** A digest-bound certificate proves
   consistency, not authorship or settlement. The naming
   ("Proof-of-Payment") runs ahead of the cryptography until issuer
   signing/anchoring exists; docs and demo label this, but the
   architecture should close it, not just disclose it.

## Recommendations (priority order)

1. Pilot + independent reproduction before new surface area — the
   architecture's claims are testable; nobody external has tested
   them. (Highest impact, zero code.)
2. Persist autopilot cases (reuse PostgreSQL recovery repository) and
   make restart-resume part of its contract.
3. Move firewall/autopilot/certificate decisions into the Rust kernel
   or explicitly scope them as JS-layer policy; extend parity vectors
   either way.
4. Sign certificates and policies (issuer key outside Praesidium, verify
   inside) or rename to decision certificate until then.
5. Optional dual-Horizon evidence mode with disagreement = UNKNOWN.
6. Deprecate file/SQLite stores for anything beyond local dev, in
   docs and in code warnings.

## Verdict

Coherent, conservative architecture with the right invariants for
payment assurance and unusually honest boundaries. Its risks are
concentrated at the edges it discloses — process-local state,
single-source ledger evidence, unauthenticated policy/approval
values, and zero external validation — rather than hidden in the
core loop.
