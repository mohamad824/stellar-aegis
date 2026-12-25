# Threat model — independent-validation package

Scope: what this package defends, what it assumes, and what it
explicitly does not prove. The product-wide model is
`../THREAT-MODEL.md`; this file covers the evidence formats and
this verifier.

## Assets

- Integrity of exported payment evidence (receipts, bundle chain).
- Authenticity of signed proof certificates (pinned issuer keys).
- The distinction between settled, failed and UNKNOWN outcomes.

## Attackers considered

- A malicious or buggy exporter rewriting, truncating, reordering
  or replaying evidence after the fact.
- A forger resealing receipts with false claims, or minting
  certificates with a self-embedded key.
- A stale or partitioned leader emitting old evidence as current.
- A lying or lagging ledger data source (single-source trust).
- Type confusion and malformed input against the verifier itself.

## Defences verified here

- Length-prefixed canonical receipt serialization + SHA-256 digest;
  any field tamper breaks the digest.
- Hash-chained bundle with genesis/head digests, sequence and
  linkage checks, replay/duplicate/idempotency registries.
- Status rules: VERIFIED requires ledger proof fields; UNKNOWN and
  FAILED may never claim proven settlement; PROPOSED may not claim
  a transaction.
- Freshness windows: stale evidence is EXPIRED, future-dated or
  backwards-issued evidence is INVALID.
- Certificates: canonical-JSON digest + Ed25519 signature checked
  against a **pinned** issuer key; unsigned or unpinned is INVALID.
- Dual-source rule: fewer than two independent origins, or any
  disagreement, is UNKNOWN — fail-closed, never settled/failed.

## Assumptions and residual risks

- **Anchoring is out-of-band.** A fully rewritten bundle is only
  caught against an externally anchored head/count; a certificate
  is only as trustworthy as the channel that pinned the issuer key.
  Without those, the verifier warns or fails closed — it cannot
  invent trust.
- **A receipt is not proof of payment.** Ledger truth is the
  transaction itself, checked independently on Horizon/explorer.
  This package verifies evidence integrity, not ledger inclusion
  (no network in the default run).
- **Signing authorization is in-process** in the main product; an
  operator signing out-of-band bypasses Praesidium by design
  (no custody). Nothing here changes that boundary.
- Pure-Python Ed25519 verification is slow and unaudited; it is a
  cross-check, not a production cryptographic library. It contains
  no signing code and handles no private keys.
- Live-system properties (concurrency, failover, recovery) are out
  of scope here; see the repo's chaos/pilot evidence, labelled
  operator-run, with pilot/reviewer/traction still 0.
