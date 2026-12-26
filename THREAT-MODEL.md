# Threat model — Stellar Praesidium

**Secure Every Payment. Recover Every Failure.** GateCheck +
SettleBack = Stellar Praesidium.

This is the threat model an outside reviewer should attack. It is
not a security audit: **no independent reviewer, no audit, customer
pilot 0** (24 Dec 2026). Controls below name their tests; residual
risk is stated, not minimized. Companion: [SECURITY.md](SECURITY.md),
[ARCHITECTURE.md](ARCHITECTURE.md), [CLAIMS.md](CLAIMS.md),
[docs/INDEPENDENT-VALIDATION.md](docs/INDEPENDENT-VALIDATION.md).

## Assets

1. **The payout** — funds leave the sender exactly once, to the
   intended destination, amount and asset, on the intended network.
2. **The reservation record** — anti-duplicate state; if it can be
   duplicated, lost or forged, exactly-once is gone.
3. **Decision evidence** — verdict, gate result, diagnosis, recovery
   state, receipt; tampered/replayed evidence can make an operator
   believe a payment settled or is safe to reissue when it is not.
4. **The signer's attention** — the human signer outside Praesidium is
   the last control; Praesidium must never present a stale, tampered or
   ambiguous payment as ready to sign.

Praesidium holds **no keys and no custody**, so key theft from Praesidium is
out of scope by construction — verify by code inspection, don't
accept it.

## Threats, controls, residual risk

| # | Threat / failure | Control (tested) | Residual risk |
|---|---|---|---|
| T1 | Duplicate submission: retry, double-click, queue redelivery, racing workers | Reservation `(sender, idempotency_key)`; PostgreSQL `UNIQUE` arbiter, 8/32/100-client and multi-process races exactly one winner (CI, real server); intra-plan duplicates blocked; settled never released | Caller minting a fresh key per retry defeats identity (caller bug; missing-key similarity warning is a partial mitigation). Two independent stores = two winners. Async-replication failover can lose a committed reservation. |
| T2 | XDR tamper after validation: swapped destination/amount/asset/memo, extra operation (accountMerge/setOptions), inflated fee | Final gate parses and binds envelope bytes to plan metadata field-for-field; unclaimed operation types refused; fee cap default 100/op (`test/signing-and-recovery-states.test.mjs`) | A signer who signs outside Praesidium, or a compromised wallet displaying different bytes than it signs, is beyond Praesidium. |
| T3 | Gate bypass: forged `{ok:true}`, serialized/replayed verdict, signing without gate | One-time authorization (A in-memory unsigned, single-process only; B file-backed signed, one host/shared filesystem, not multi-host; C PostgreSQL-backed signed, shared across hosts using the same PostgreSQL database, not proof of production HA); wallet adapter consumes it exactly once for the exact envelope; serialized/forged verdicts refused | Unsigned form is in-process only: a second process must re-run the gate or use a signed durable form; out-of-band signing cannot be prevented (no custody). |
| T4 | Duplicate signing of the same envelope | Consumption burns network+XDR hash before the wallet call; re-issued authorization still refused; concurrent attempts: exactly one wins; wallet failure keeps the burn | Burn registry is per-process (see T3). On-chain sequence consumption is the backstop once the first submission lands. |
| T5 | Wrong network: testnet envelope signed as mainnet or vice versa | Gate pins expected passphrase (default PUBLIC), plan label must match pin, wallet pins its network, authorization carries the network; tx hash is network-bound | Operator explicitly pinning the wrong network everywhere is an operator error Praesidium cannot distinguish from intent. |
| T6 | Wrong account / sequence: envelope source ≠ signer, stale sequence, missing sequence metadata | Source/sender/operation-source binding; envelope sequence == `sequenceUsed+1`; freshness vs live sequence, consecutive per signer; missing metadata = UNVERIFIED fail-closed | Live sequence evidence is only as fresh as the caller's Horizon read; a race between gate and signing can stale the envelope (it then fails on-chain, safely, rather than paying wrongly). |
| T7 | Reservation forgery/reuse: unknown, settled, expired, duplicated or other-plan reservation ID; sender/key wildcard | Exact sender+key matching both directions; exactly one supplied ID per payout; settled/expired/unknown refused | Reservation IDs are bearer references inside the operator's system; anyone with store access can read them. Protect the store like payment state. |
| T8 | Uncertain outcome: submitted, response lost; reissue double-pays, abandonment never pays | Explicit states NOT_SUBMITTED/SUBMITTED/PENDING/CONFIRMED/FAILED/UNKNOWN; uncertain never CONFIRMED/FAILED, never reissued; CONFIRMED requires ledger operation proof (bound index when ambiguous) | Horizon lag/error keeps payouts UNKNOWN longer (availability cost, chosen over double-pay). A payout can sit UNKNOWN until evidence or expiry resolves it. |
| T9 | Unsafe reissue: repair planned/submitted but not effective; unknown failure class | Staged repair verification with fresh ledger evidence, revalidated before reissue; reissue allowlist, unknown = manual review; plan/submission proves nothing | Evidence freshness is bounded by caller max-age; issuer authorization changes after verification can still fail the reissue on-chain (safe failure, fee loss). |
| T10 | Forged/replayed evidence: bare hash as settlement proof, tampered receipt, duplicate operation claimed twice | `mark_settled_verified` atomic exact-match; bare-hash helper test-only; receipt canonical SHA-256 + replay registry; ambiguous identical ops prove nothing without bound index | Receipt integrity is tamper-evidence, not a signature: anyone can seal a receipt; verification proves consistency with a digest, not authorship. |
| T11 | Infrastructure failure: PostgreSQL/Horizon unreachable, partition, rollback, expiry | Fail closed: no reservation/evidence, no signing handoff; partition heal blocked by existing winner; expiration/rollback/reconnect tested vs real PostgreSQL | Single-server simulation only — production multi-server, physical partition and failover are **not proven**. Availability during outages is sacrificed for safety. |
| T12 | Malicious/buggy caller: missing key, key reuse with different details, malformed XDR/evidence, secret-shaped input | Fail-closed validation (destination/issuer/asset/passphrase shape); XDR fuzz corpus never passes gate; secrets refused on SDK/REST/MCP surfaces | REST bearer check is a minimal shared secret, not production auth; deploy behind a real gateway. No rate limiting in the reference server. |
| T13 | Transport lying/lagging: stale or partial Horizon data | Evidence distinguishes exists / missing (404) / unknown (error); unknown never treated as missing or OK; freshness bounded by max-age | A fully compromised Horizon view can mislead diagnosis; cross-checking independent Horizon instances is operator policy, not built in. |
| T14 | Compromised/careless operator signs DRAFT, reissues manually, supplies wrong hash | Unsafe state is unmissable (DRAFT — DO NOT SIGN, UNKNOWN holds); evidence tamper-evident | Out of Praesidium's control by design (no custody). Praesidium's duty is clarity, not coercion. |

## Out of scope

- Compromise of operator signing keys, wallet, or host.
- Stellar consensus safety, Horizon correctness beyond
  freshness/unknown handling (T13), Stellar SDK correctness.
- Fiat rails, KYC/AML, sanctions, accounting/tax.
- Denial of service against the operator's deployment beyond
  fail-closed behaviour.
- Social engineering of the human signer.
- Soroban contract safety: the Soroban adapter is an unsigned
  invocation descriptor, not a contract audit.

## Assumptions a reviewer should challenge

1. The human signer actually gates (refuses DRAFT).
2. Idempotency keys are stable per intended payout.
3. All workers for a payout share one logical reservation store.
4. Ledger evidence is eventually readable from Horizon or equivalent.
5. The signing process runs the gate (unsigned authorization is
   in-process and not transferable; signed authorization is
   consumed exactly once from the file or PostgreSQL registry)
   and the wallet signs the bytes it displays.

## TOP5 additions
Forged Horizon evidence (hash mismatch rejected), chain fork by
concurrent writers (UNIQUE prev_hash), restart duplicate reissue
(in-flight → UNKNOWN), stale evidence reuse (UNVERIFIED + expiry),
look-alike asset (registry + heuristics labelled). Residual: lying
Horizon mirror, DB credential holder, compromised operator host.
See docs/SECURITY-TEST-RESULTS.md.

## Fase 6–11 additions
- **Cross-language drift:** JS and Rust deciding differently is a
  threat in itself; mitigated by 1,200 shared differential vectors
  gated in CI. Residual: vectors cover decision components, not
  every XDR byte path (covered by signing-gate suites separately).
- **Evidence forgery:** tampered/duplicate/replayed/truncated/
  wrong-network evidence is classified INVALID/INCOMPLETE by the
  verifier; a fully rewritten bundle still requires an externally
  anchored head/count to detect — stated in every verifier result.
- **Dashboard deception:** simulator/portal run production modules
  in-browser; a served page could still be modified by its host —
  verify from a clean clone for independent assurance.

## Ecosystem adapter threats (25 Dec 2026)

- **Duplicate instruction from another system** (SDP retry, worker
  restart, facilitator replay): cross-system idempotency converges on
  one reservation; a second transaction hash for one instruction
  escalates as duplicate-payout risk. Store failure fails closed.
- **Policy bypass / approval substitution**: approvals and execution
  authorizations bind the exact instruction fingerprint, payment
  identity, and network; role separation and single-use nonce are
  enforced; replay and expiry are refused.
- **Receipt forgery**: integrity digest rejects tampering; settlement
  still requires matching authoritative ledger evidence — a valid
  digest alone never proves payment.
- **Evidence aging out of RPC retention**: reconciliation reports
  MISSING_EVIDENCE (unresolved), never assumed settled; archival
  sources (Horizon history, Hubble, Galexie, operator indexer) are
  the documented path for older evidence.
- **Adapter overclaim**: the SDP adapter was tested against an operator-run
  local SDP 7.2.0 deployment (testnet SUCCESS ledger 6434451, smoke
  ledger-verified 1/1), not a third-party tenant or production;
  claiming more than that run would be a documentation-integrity
  failure, guarded by the docs consistency gate.

Signing scope (A/B/C): A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; this is not proof of production HA.
