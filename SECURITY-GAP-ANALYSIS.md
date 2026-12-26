# Security Gap Analysis — Stellar Praesidium (25 Dec 2026, base `f63df66`)

> **HISTORICAL — superseded snapshot** (base `f63df66`). Statements below describe that stage only and are not current claims; current signing scope is A/B/C in SECURITY.md and current counts are in TEST-RESULTS.md.

Gaps between the security design (SECURITY.md, THREAT-MODEL.md) and a
production-grade posture. **No security audit and no independent
reviewer exist; pilot is 0.** Severities are operator-assessed for a
future production deployment, not for the current testnet/demo stage.
Nothing here is a newly discovered exploitable bug in the tested
invariants; these are the known residual risks, ranked.

## Gap register

| # | Gap | Severity | Evidence / where | Remediation |
|---|---|---|---|---|
| G1 | Certificate is digest-only, not signed: anyone can mint a well-formed "Proof-of-Payment Certificate"; verification proves consistency, not authorship or settlement | High (trust) | `src/top5.mjs` issue/verifyCertificate; LIMITATIONS.md | Issuer signature (key outside Praesidium) + anchored head; until then label as decision certificate everywhere |
| G2 | Firewall policy + approvals unauthenticated: approvals are bare strings, policy has no signature/version/provenance; whoever controls the calling process controls the policy | High (multi-party) | `evaluateFirewall` approvals `Set`; ARCHITECTURE-REVIEW.md | Signed, versioned policy documents; approval records bound to authenticated identities |
| G3 | Signing authorization + duplicate-signing burn are in-process only; second process or out-of-band signer bypasses by construction | Medium | `src/signing-gate.mjs`; THREAT-MODEL T3/T4 | Document as library-scope guarantee; shared burn registry (PostgreSQL) for multi-process operators |
| G4 | Single Horizon view trusted for sequence freshness, diagnosis, settlement proof | Medium | `src/horizon.mjs`, `src/ledger-settlement.mjs`; T13 | Dual-source evidence mode; disagreement → UNKNOWN |
| G5 | Recovery Autopilot cases in-memory; restart loses UNKNOWN tracking | Medium | `src/top5.mjs` RecoveryAutopilot `Map` | Persist cases via PostgreSQL recovery repository; restart-resume tests |
| G6 | REST reference server: shared bearer token, no rate limiting, no per-tenant isolation | Medium (if exposed) | `src/rest.mjs`; T12 | Deploy behind gateway; add rate limits + scoped tokens before any hosted offering |
| G7 | Async-replication failover can lose a committed reservation (exactly-once window = replication lag) | Medium | docs/INDEPENDENT-VALIDATION.md §9; T1/T11 | Synchronous-commit guidance for the reservation store; document RPO explicitly per deployment |
| G8 | Caller-minted fresh idempotency key per retry defeats duplicate identity | Medium | T1; similarity warning is partial | Require stable keys at API boundary; stronger similarity hold for keyless payouts |
| G9 | Reservation IDs are bearer capabilities inside the operator system | Low–Medium | T7 | Treat store as payment state; scoped access, audit reads |
| G10 | Evidence bundle fully rewritable if head/count not externally anchored | Low–Medium | `src/verifier.mjs` warning; Python tool same | Publish/anchor head per export; verifier already warns when unanchored |
| G11 | Python verifier canonical-JSON float formatting can differ from JS for non-integer payloads (chain exports) | Low | `tools/verify_evidence.py` docstring | Restrict chain payloads to int/string/bool (current practice); document |
| G12 | Supply chain: 2 runtime deps but SDK is large; axios override pin needs ongoing audit | Low | package.json overrides; CI dependency-audit + cargo-audit | Keep lockfile-exact installs + audit jobs; review override on SDK upgrades |
| G13 | No independent validation of any of the above | High (assurance) | CLAIMS.md known gaps | External reviewer reproduction (docs/INDEPENDENT-VALIDATION.md) + pilot |

## What is NOT a gap (tested controls)

- Destination/issuer/amount/memo substitution, fee escalation, wrong
  network, malformed XDR: fail closed at inspector, firewall and
  final gate (adversarial suites + `demo/elite-demo.mjs`).
- Duplicate reservation under concurrency: PostgreSQL unique arbiter,
  8/32/100-client races in CI, exactly one winner.
- UNKNOWN outcome: never confirmed, never reissued; settlement only
  on bound ledger operation proof, never a bare hash.
- Receipt/bundle/chain tamper, reorder, truncation, replay: detected
  by JS, Rust and Python verifiers against anchored head/count.
- Secret-shaped input refused at SDK/REST/MCP; no signing code path
  exists to abuse.

## Residual-risk statement

For its current stage (testnet evidence, offline demos, no pilot) the
residual risk is acceptable and honestly labelled. For production
money, G1/G2/G13 are blocking: unsigned certificates and
unauthenticated approvals must not be presented as controls between
distrusting parties, and no claim should ship without external
reproduction. The architecture's strength — no custody, fail-closed
gates, verifiable evidence — means the worst realistic failure is an
operator being misled, not funds being taken by Praesidium itself; the
gaps above are ranked by how easily they mislead.
