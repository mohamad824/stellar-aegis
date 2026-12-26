# Final Consistency & Release Hardening — 26 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: 3a6c643
timestamp: 2026-12-26T06:52:00Z
reproduction: npm ci && npm run judge:path && npm test && cargo test --manifest-path rust/Cargo.toml && npm run docs:check
result: final consistency pass at anchor 3a6c643 baseline 21bc9d7; JS 569 pass / 0 fail / 31 skipped, Rust 62 pass / 0 fail, judge:path 4/4 PASS; pilot 0, independent reviewer 0, not production-ready
validation: operator-run
historical-reason: dated stage report at anchor 3a6c643 (26 Dec 2026); superseded as current claim by anchor 9797949 truth audit, body preserved as dated evidence
-->

Scope freeze honoured: no new product modules; the workflow stays
VALIDATE → PROTECT → RECOVER → VERIFY. This pass only synchronizes
evidence and claims with the shipped implementation, plus one
tooling fix (`scripts/validate.mjs`, below). Video held by Zul;
BUIDL not submitted by this work.

## Baseline verified (not assumed)

- `main` HEAD `21bc9d7`, product/test anchor `3a6c643`, version
  0.2.0 — all three confirmed against the live repo before editing.
- Actual re-runs on 26 Dec 2026 (operator-run): `npm test` JS
  **569 pass / 0 fail / 31 skipped** (600 tests; skipped are
  PostgreSQL/environment-gated, never counted as passed);
  `cargo test --manifest-path rust/Cargo.toml` Rust **62 pass /
  0 fail**; `npm run judge:path` **4/4 PASS**; docs gate green
  after this pass (184 checked).
- PostgreSQL regression against baseline `21bc9d7`: CI run
  51907077531 (all 11 jobs success, incl. `rust-postgres` with
  required EXECUTED markers for Rust and JS PostgreSQL suites) and
  a fresh Database Integrity dispatch, run 51912239612, success —
  markers present include receipt race, same-receipt storm,
  barrier-32, loser-rows-absent, operation/idempotency race,
  crash-mid-register, lock-timeout, bare-client receipt, identity
  conflicts, security registries, fencing authority,
  failure-reconnect, multi-process race and 8/32/100/200-client
  races. No local PostgreSQL server exists on this VM, so PG
  evidence is CI-run against real PostgreSQL, labelled as such.

## Inconsistencies found and fixed

1. **Signing authorization claims understated the shipped
   PostgreSQL form.** README/SECURITY/CLAIMS/INDEPENDENT-VALIDATION/
   JUDGE-BRIEFING/TOP5 and the docs-consistency semantic gate itself
   still stated the file-registry form as the ceiling ("not
   multi-host") although `PostgresSecurityRegistries.
   signingAuthorizations` + `consumeSigningAuthorizationAsync`
   ship shared-across-hosts consumption. All now distinguish:
   A. in-memory unsigned authorization (in-process only);
   B. file-backed durable authorization (signed, pinned authorizer
   key, exactly-once cross-process on one host/shared filesystem,
   not multi-host); C. PostgreSQL-backed signed authorization
   (exactly-once across hosts sharing one PostgreSQL database,
   expiry/revocation/replay refused, database outage fails closed
   with no in-memory fallback, not production HA proof). The
   duplicate-signing burn split (file vs PostgreSQL) is stated the
   same way, and the semantic gate now requires the A/B/C form so
   the drift cannot silently return.
2. **Strict mode sounded automatic.** It is opt-in: with nothing
   configured the actual default is permissive `single-operator`
   (warned on every evaluation). README/SECURITY/SECURITY-GAP now
   state the default, the explicit strict switches,
   `requireExplicitDeploymentMode` (unconfigured = DENY), the
   production-declaration REST startup refusal, PostgreSQL-outage
   fail-closed behaviour, and which registries are single-host
   (`shared: false`) vs PostgreSQL-shared (`shared: true`).
3. **Stale counts.** SECURITY-GAP-ANALYSIS cited JS 525/19;
   MARKET_FIT_REPORT cited JS 544/18 at the current anchor; CLAIMS
   said 18 PostgreSQL skips. All now cite the canonical
   569/0/31 (Rust 62). PRAESIDIUM-ENGINEERING-AUDIT and
   TOP-5-READINESS-REPORT are historical snapshots and now carry a
   current-canonical pointer; their dated bodies are unchanged.
4. **Automated failover described as not implemented.** The
   controller (fencing epoch, quorum, split-brain protection, no
   unsafe promotion) plus durable PostgreSQL fencing authority
   exist and are tested; what does not exist is a real multi-host
   orchestrator deployment or production HA. Wording corrected in
   README/SECURITY/CLAIMS/JUDGE-BRIEFING/SECURITY-GAP.
5. **`npm run validate` could not pass.** Its evidence-verifier
   step expected exit 0, but the verifier is UNANCHORED (exit 3)
   without an externally pinned head — by design. Validate now
   pins the sample bundle's head/count outside the document;
   DEMO-INSTRUCTIONS and INDEPENDENT-VALIDATION exit claims
   corrected the same way. This is the one code change; it moves
   the test anchor, and the sync docs were re-cited to the new
   anchor in the follow-up sync commit (two-commit dance).

## Remaining limitations (unchanged, stated plainly)

Pilot operator 0, independent reviewer 0, no security audit, WTP
not measured, not production-ready, no production HA proof (one
PostgreSQL server or operator-run HA pair is the arbiter; DB
credentials are inside the trust boundary), testnet-weighted
evidence, MPP mapping-only, disk-full simulated, video held,
BUIDL not submitted. Skipped tests (31 locally) are
environment-gated and execute in CI; they are never reported as
passed.
