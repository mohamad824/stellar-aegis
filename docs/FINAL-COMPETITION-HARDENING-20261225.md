# Final competition hardening — Stellar Praesidium (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 5529e69
timestamp: 2026-12-25T08:50:39Z
reproduction: npm test && cargo test --manifest-path rust/Cargo.toml && npm run docs:check
result: synchronized to anchor 5529e69; JS 391 pass / 0 fail / 18 skipped, Rust 62 pass / 0 fail operator-run; docs-consistency checked=90 passed=41 exempt=49 failed=0; pilot 0, independent reviewer 0; video held, BUIDL not submitted
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run final docs synchronization to product anchor `5529e69`
("Final competition hardening: durable signing authorization registry,
pilot feedback/timing, MPP/x402 audit+E2E (JS 391)"). **Video held by
Zul. BUIDL NOT submitted.** Submit only after Zul preview + explicit
confirmation. Deadline 30 Dec 2026 03:00 WIB. Canonical workflow:
VALIDATE → AUTHORIZE → EXECUTE (unsigned handoff) → MONITOR/RECONCILE →
RECOVER → VERIFY. GateCheck + SettleBack = Stellar Praesidium
(spelling: GateCheck).

## What the anchor shipped

- **Durable signing authorization registry** (`src/shared-registry.mjs`,
  `src/signing-gate.mjs`): unsigned authorization is in-process only;
  a signed authorization (pinned authorizer key, nonce + expiry)
  registered in `FileSigningAuthorizationRegistry` may be consumed
  exactly once cross-process on one host/shared filesystem, not
  multi-host; a serialized token alone never authorizes signing;
  replay, expiry, revocation, and registry corruption fail closed.
  The previous unqualified "authorization is in-process only" claim
  is superseded and no longer stated in the sync set; the semantic
  gate (`SEMANTIC_CLAIMS.signing-auth`) now enforces the bounded form.
- **Pilot feedback/timing** (`docs/PILOT-KIT.md`, `scripts/pilot.mjs`):
  onboarding checklist, structured feedback, operator-reported
  integration-time measurement. Instrumentation only — pilot 0, no
  feedback received, no integration time measured.
- **MPP/x402 audit + E2E** (`docs/MPP-X402-AUDIT-20261225.md`,
  `test/pilot-mpp-x402-e2e.test.mjs`): both adapters mapping-only; no
  wire protocol, facilitator client, or peer interop; fixture E2E is
  simulation-only evidence.

## Tests (re-run during this sync, operator-run)

| Command | Result |
|---|---|
| `npm test` | 409 tests: JS suite: 391 pass / 0 fail / 18 skipped (18 PostgreSQL suites skip without a server; run in CI) |
| `cargo test --manifest-path rust/Cargo.toml` | Rust 62 pass / 0 fail |
| `npm run docs:check` | checked=90 passed=41 exempt=49 failed=0 |

Unchanged evidence numbers, stated identically across the sync set:
Rust↔JS parity 10,000 vectors; PostgreSQL races 8/32/100/200 clients
in CI; RIVF adversarial 10/10 suites, 79 checks, blind 80/80;
dual-Horizon (two distinct-origin sources must agree exactly,
disagreement is UNKNOWN/UNVERIFIED, no single-source fallback,
corroborates the indexer view not consensus, mock sources in tests,
live dual-source run recorded operator-run); physical two-VM chaos
run 51739053477 PASS 16/16, chassis/AZ anti-affinity not guaranteed,
not a production multi-server deployment.

`scripts/validate.mjs` expected count was still 365 at the anchor
(the product commit did not update it, so the gate failed on
canonical-count disagreement: anchor subject JS 391 vs validate
365); this sync updates it to expect 391 pass. Commit-strategy note:
`scripts/validate.mjs` is an anchor path by design
(`isAnchorPath('scripts/validate.mjs') === true`, fixture-asserted),
so committing that one-line change inside a docs-sync commit would
move the anchor to the sync commit and turn the gate red until the
sync docs are re-cited to it. Land it with the product commit
(amend/rebase, then re-cite headers to the resulting hash) or as its
own tooling commit followed by a header re-cite — not silently
inside the docs sync.

## Docs synchronized in this pass

README.md, TEST-RESULTS.md (new current `5529e69` section; the two
previous "(current)" sections demoted to historical with their
stage counts kept as dated history), SECURITY.md (status line now
synchronized to `5529e69`, replacing the stale `1ccd33f`),
CLAIMS.md, DEMO.md, docs/JUDGE-BRIEFING.md, docs/DEMO-SCRIPT.md
(simulation / fault injection / real testnet labelled per segment,
canonical workflow, 391/62/parity 10,000/PG 8/32/100/200),
docs/TOP5_TECHNICAL_REPORT.md and docs/MARKET_FIT_REPORT.md (were
077a08e / JS 362; now anchor `5529e69`, JS 391 — and both added to
`SYNC_DOCS` in `scripts/docs-consistency.mjs` so they cannot drift
again; fixture in `test/docs-consistency.test.mjs` updated),
docs/BUIDL-DRAFT.md (79 checks, dual-Horizon, GateCheck spelling,
video held, NOT submitted), docs/INDEPENDENT-VALIDATION.md,
docs/REVIEWER-RESULT-TEMPLATE.md, docs/INDEPENDENT-VALIDATION.json
(finalCommit/currentCommit `5529e69`, js-all 391, expected output
391). TOP-5-READINESS-REPORT.md now carries an explicit historical
header in the file itself (status: historical, commit 291a3b8,
superseded by TEST-RESULTS at `5529e69`) plus a HISTORICAL banner;
its JS 251 / Rust 58 / parity 5,000 scores are dated evidence, not
current claims. Header timestamps in the sync set were set to the
actual sync time (25 Dec 2026, ~08:49–08:50 UTC / 15:49–15:50 WIB);
no sync header is future-dated.

## Limitations (unchanged, stated plainly)

Pilot 0, independent reviewer 0, no independent validation, no
security audit, traction 0/0, not production-ready, testnet only.
Market: no operator has validated willingness to use or pay; the
pilot kit's feedback/timing instrumentation has produced no data.
MPP/x402 mapping-only, no interop. Durable authorization registry
and burn registry are one host/shared filesystem, not multi-host,
not NFS. Two-VM chaos is one operator-run dispatch; anti-affinity
not guaranteed; not production HA. Out-of-band signing bypassing
Praesidium cannot be prevented (no custody). Rust kernel does not
parse XDR; JS XDR binding required before signing.

## Submission readiness

Ready to submit **only** on Zul's word: BUIDL draft synchronized to
`5529e69` (docs/BUIDL-DRAFT.md), judge briefing + demo script
current, repo/demo/judge pages linked from the draft, docs gate
green. Blockers that remain Zul's decisions, not code: video held
by Zul (not attached), BUIDL not submitted, submit only after Zul
preview + explicit confirmation, before 30 Dec 2026 03:00 WIB.

## Odds (calibrated, not a promise)

Top 5 **10–20%** if the video is released and the BUIDL submitted
before the deadline (field ~791 builds, ~15–20 at/above class in
the sampled set, shared pilot-zero/reviewer-zero weakness across
all entries; basis in docs/TOP5_TECHNICAL_REPORT.md). **0% without
submission** — an unsubmitted entry cannot place, however green the
gate is.
