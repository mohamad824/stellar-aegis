# Focus three: one-sentence hero, simpler homepage, checkable market need — 26 Dec 2026

<!-- docs-consistency: v1
status: current
commit: d95f266
timestamp: 2026-12-26T12:35:00Z
reproduction: npm test && node scripts/docs-consistency.mjs
result: JS 613 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

1. **Hero is one strong sentence.** Under the headline, the lede is now
   a single sentence carrying problem and all three pillars:
   "When a network timeout leaves a marketplace unsure whether a
   seller was paid, Praesidium prevents the duplicate payout, recovers
   the uncertain outcome without a blind retry, and proves the
   settlement on Stellar." A regression test counts sentence
   terminators in the lede and requires exactly one. Canonical
   positioning moved below the hero, stated once, not repeated in it.
2. **Homepage simplified.** Version and judge-path chips removed
   (honest-status and suite-count chips stay); the 500-payment demo
   scenario collapsed into a `<details>` so the first screen is
   headline → one sentence → two CTAs → problem → evidence.
3. **Market need, checkable.** New "Why this matters" section and
   docs/MARKET-NEED-EVIDENCE.md: SDP volume $4.2M YTD +50% QoQ
   (Stellar Development Foundation Q3 2025 report), APQC median 1.5%
   duplicate-or-erroneous disbursements (secondary reporting,
   labelled), 94–205 payout-class failures per 5,000 mainnet
   transactions scanned. Each claim carries source, access date, what
   it proves and what it does not. None of it is adoption: pilot 0,
   independent reviewer 0, willingness-to-pay unmeasured, Market Fit
   remains the weakest category.

Screenshots verified visually (desktop + mobile, no overflow):
docs/ux/focus-three-index-1280.png, docs/ux/focus-three-index-390.png.
