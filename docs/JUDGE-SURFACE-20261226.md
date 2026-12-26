# Judge Surface Cleanup — 26 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: c9d24b0
timestamp: 2026-12-26
reproduction: npm test && node scripts/docs-consistency.mjs
result: dated report; JS 584 pass / 0 fail / 31 skipped operator-run at anchor c9d24b0; pilot 0, no independent reviewer
validation: operator-run
historical-reason: dated stage report, counts describe this stage only
-->

Four judge-surface concerns fixed:

1. **README shortened 859 -> ~150 lines.** Technical detail (PostgreSQL,
   signing authorization, multi-host, concurrency, architecture) moved
   verbatim to `docs/TECHNICAL-REFERENCE.md`; nothing deleted. The docs
   gate's full semantic claim set moved with it — TECHNICAL-REFERENCE now
   carries the same requirements README used to; README keeps
   honest-status, abc-scope, and strict-default requirements.
2. **Five-document path.** README and `docs/INDEX.md` now open with
   "Read only these five" (judge guide, interactive comparison,
   plain-language guide, SECURITY, CLAIMS); everything else is labelled
   archive/reference, not required reading.
3. **Internal names cleaned from judge surfaces.** README, index, start,
   dashboard, compare, evidence, judge pages, JUDGE-GUIDE, and INDEX no
   longer mention earlier standalone component names. They remain only
   as historical provenance inside the technical reference.
4. **Differentiation shown, not just explained.** `compare.html` now has
   an interactive five-step simulation: the same payout times out under
   SDP alone, Horizon alone, and SDP + Praesidium, showing the
   double-pay moment and where each tool stops. Labelled SIMULATION,
   keyboard-operable, aria-live status. Linked from the landing page,
   README, and judge guide. Screenshot:
   `docs/ux/compare-diff-demo-1280.png`.

Regression: `test/judge-surface.test.mjs` (3 tests). Honest limits
unchanged: pilot 0, independent reviewer 0, security audit 0,
willingness-to-pay not measured, not production-ready, shared
PostgreSQL is not proof of production HA. Video held; BUIDL not submitted.
