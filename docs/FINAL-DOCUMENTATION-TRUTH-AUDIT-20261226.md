# Final Documentation Truth Audit — 26 Dec 2026

<!-- docs-consistency: v1
status: current
commit: 58ab20b
timestamp: 2026-12-26
reproduction: npm run docs:check && npm test && npm run judge:path && npm run validate
result: truth audit at anchor 58ab20b; JS 611 pass / 0 fail / 31 skipped, Rust 62 pass / 0 fail, judge:path 4/4 PASS, validate 5/5 PASS, docs gate 197 checked 0 failed; pilot 0, independent reviewer 0, not production-ready
validation: operator-run
-->

Operator-run. Pilot 0, independent reviewer 0, no security audit,
WTP not measured, not production-ready. Video held; BUIDL not
submitted. Baseline HEAD `8b4afb7`, implementation baseline
`21bc9d7`, previous canonical anchor `3a6c643`; new product anchor
`58ab20b` (the distributed-reliability generator fix below is a
product-path change, so the anchor moved and living docs were
re-synced to it; JS count unchanged).

## Exact distinctions enforced

Signing scope (A/B/C): A. In-memory unsigned authorization is
single-process only. B. File-backed signed authorization and the file
burn registry are cross-process on one host/shared filesystem, not
multi-host. C. PostgreSQL-backed signed authorization and the
PostgreSQL burn registry are shared across hosts using the same
PostgreSQL database; this is not proof of production HA.

Strict mode is opt-in, not automatic; the unconfigured default is
permissive single-operator (warned); production must configure
strict/multi-operator explicitly.

## What was wrong and corrected

The sync set already carried A/B/C, but duplicated scope statements
outside it still stated the file form (or the in-process form) as
the ceiling after the PostgreSQL form shipped:

- `docs/MULTI-HOST-SECURITY-BOUNDARY.md` said the multi-host
  arbiter is PostgreSQL "only for reservations"; table rows omitted
  form C. Corrected rows, non-claims, and deployment rule.
- `docs/DISTRIBUTED-RELIABILITY.md` + `.json` listed cross-host shared
  burn/authorization registries as not proven and limited the
  claim to the file registry. Fixed at the generator
  (`scripts/distributed-reliability.mjs`, anchor `58ab20b`),
  regenerated; `docs/VALIDATION-RESULTS.json` /
  `docs/VALIDATION-REPORT.md` regenerated from it. Only production
  HA / real multi-host orchestrator proof remains not-proven.
- `docs/FINAL-READINESS-AUDIT.md`, `docs/SECURITY-VALIDATION.md`:
  unqualified one-host burn/authorization ceiling corrected.
- `docs/INTERFACES.md`: the in-process-only signing
  authorization label relabelled as the unsigned form; A/B/C stated.
- `LIMITATIONS.md`, `DEMO.md`: in-process signing
  authorization and manual-promotion wording corrected — the
  automated failover controller with durable PostgreSQL fencing
  authority exists and is tested; production HA is not proven.
- `ARCHITECTURE.md`, `THREAT-MODEL.md` (T3 + assumption 5),
  `docs/SECURITY_MODEL.md`, `docs/SECURITY-MODEL.md`: in-process
  ceiling corrected to A/B/C.
- Duplicated ceiling sentences in `README.md`, `CLAIMS.md`,
  `docs/JUDGE-BRIEFING.md`, `docs/TOP5_TECHNICAL_REPORT.md`,
  `docs/INDEPENDENT-VALIDATION.md` (burn-registry and residual
  limits) now carry the PostgreSQL form in the same statement.
- `docs/COMPETITIVE-DIFFERENTIATION-V2.md`: "multi-host story
  simulated" corrected to missing production proof, registry scope
  stated exactly.
- A/B/C canonical paragraph added to every duplicated-claim surface:
  `docs/BUIDL-DRAFT.md`, `docs/DEMO-SCRIPT.md`,
  `docs/MULTI-HOST-SECURITY-BOUNDARY.md`,
  `docs/FINAL-READINESS-AUDIT.md`, `docs/DISTRIBUTED-RELIABILITY.md`,
  `docs/INTERFACES.md`, `docs/SECURITY-VALIDATION.md`,
  `docs/SECURITY-GAP-ANALYSIS.md`, `ARCHITECTURE.md`,
  `LIMITATIONS.md`, `THREAT-MODEL.md`, `docs/SECURITY_MODEL.md`,
  `docs/SECURITY-MODEL.md` (sync set already carried it).
- Historical snapshots labelled, bodies preserved: visible
  HISTORICAL banners added to `ARCHITECTURE-REVIEW.md`,
  `AUDIT-BASELINE.md`, `COMPETITIVE-ADVANTAGE.md`,
  `COMPETITIVE-ANALYSIS.md`, root `SECURITY-GAP-ANALYSIS.md`
  (their in-process-only statements are dated stage evidence, not
  current claims). Dated stage reports at anchor `3a6c643`
  (`ENGINEERING-HARDENING-9`, `FINAL-CONSISTENCY-RELEASE`,
  `FINAL-SECURITY-RELIABILITY`, `P0-P1-P2-DASHBOARD-FAILOVER`,
  `PG-FAILURE-IDENTITY-STRICT`, `UX-UI-REDESIGN-REPORT`) relabelled
  `status: historical` with reasons; bodies unchanged.
  `TOP-5-READINESS-REPORT.md` current-canonical pointer updated to
  anchor `58ab20b`; its dated body is unchanged.
- Living docs re-synced to anchor `58ab20b` (header commit/result,
  current-anchor statements, `docs/INDEPENDENT-VALIDATION.json`,
  `docs/EVIDENCE-METRICS.json` regenerated, evidence manifest
  regenerated).

## Gate upgrade (`scripts/docs-consistency.mjs`)

- New semantic claims `abc-scope`, `strict-default`,
  `production-ha` with required canonical forms and forbidden
  contradiction phrasing (unqualified in-process ceiling, one-host
  burn/authorization ceiling without file/PostgreSQL qualifier,
  PostgreSQL form negated, file form claimed across hosts,
  cross-host shared registry listed as not-proven,
  forbidden: strict automatic/by-default, forbidden: production HA claimed proven,
  automated failover claimed absent / manual promotion).
- Scan scope widened: every `status: current` document (not only
  the sync set), living no-header documents (`ARCHITECTURE.md`,
  `DEPLOYMENT.md`, `LIMITATIONS.md`, `THREAT-MODEL.md`,
  `PRAESIDIUM-ENGINEERING-AUDIT.md`, `independent-validation/*.md`),
  and evidence JSON (`docs/DISTRIBUTED-RELIABILITY.json`,
  `docs/VALIDATION-RESULTS.json`, `docs/EVIDENCE-METRICS.json`).
  Duplicated-claim documents must carry the exact A/B/C form;
  README/SECURITY/docs SECURITY-GAP must also carry strict opt-in.
  Historical documents and explicitly historical sentences remain
  exempt so dated evidence is not rewritten.
- Negative fixtures in `test/docs-consistency.test.mjs` (assertions
  inside existing tests; suite count unchanged): 13 injected
  contradictions across the three new claims must fail, canonical
  A/B/C + strict + HA text must pass required checks, a
  file-ceiling-only document must fail them, historical sentences
  stay exempt.
- Verified order: with the upgraded gate and uncorrected docs the
  gate failed (exit 1, contradictions in BUIDL-DRAFT, DEMO-SCRIPT,
  DISTRIBUTED-RELIABILITY, FINAL-READINESS-AUDIT, INTERFACES,
  MULTI-HOST-SECURITY-BOUNDARY, SECURITY-GAP-ANALYSIS and more);
  after correction it passes.

## Actual test results (operator-run, 26 Dec 2026)

- `npm run docs:check`: checked=197, failed=0 (after this report;
  196 checked before it).
- `npm test`: JS 611 pass / 0 fail / 31 skipped (600 tests;
  skipped = PostgreSQL/environment-gated, run in CI, never counted
  as passed).
- `npm run judge:path`: 4/4 PASS.
- `npm run validate`: 5/5 PASS (judge:path, JS 602/0/31, Rust
  62/0, evidence verifier, demo). First run in a shell without
  `~/.cargo/bin` on PATH failed the Rust step (cargo not found);
  re-run with PATH corrected passed 5/5. No code change involved.

## Remaining limitations

Pilot 0, independent reviewer 0, security audit none, WTP not
measured, not production-ready, production HA not proven, no real
multi-host orchestrator, chassis/AZ anti-affinity not guaranteed.
The semantic gate is a curated claim registry, not NLP: new shipped
mechanisms or new limits must be added to it in the same change.
