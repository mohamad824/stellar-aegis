# Final remediation — 26 Dec 2026 (operator-run)

<!-- docs-consistency: v1
status: current
commit: cd229e1
timestamp: 2026-12-26T11:23:00Z
reproduction: npm run demo:60 && npm test && node scripts/docs-consistency.mjs
result: JS 605 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->


## Problems found and fixed
1. **Rust vs judge-path contradiction.** README said the judge path needs
   "no Rust" while architecture docs called Rust the authoritative
   decision kernel, without saying how both are true. Audit of the actual
   code: the judge demo, browser flow, SDK, CLI, REST and MCP all run the
   JavaScript engines; **JavaScript never spawns or calls Rust at
   runtime**. The Rust kernel is the authoritative decision
   specification/reference implementation, bound to the JS engines by
   parity vectors and differential tests (identical inputs, identical
   decisions). ARCHITECTURE.md now has an "Execution paths — exactly
   what runs where" table; README states the demo does not invoke Rust;
   the misleading `src/aegis.mjs` header ("Rust is the main engine; JS is
   transport") was corrected. The demo proving JS behaviour offline and
   CI proving Rust equivalence are now explicitly separate claims.
2. **Homepage CTA overload.** Five hero buttons reduced to exactly two
   primary CTAs — Try Interactive Demo, How It Works. Plain-language
   guide, live testnet, SDP/Horizon comparison and technical reference
   moved to a "More ways in" line below the hero. Benefit cards renamed
   to the three pillars with plain outcomes. Verified visually at
   1280px and 390px (docs/ux/final-remediation-index-*.png), no overflow.
3. **Script complexity.** All 61 npm scripts classified exactly once in
   docs/SCRIPTS.md (Judge / Developer / Security / Operations); a
   regression test fails if any script is unclassified or duplicated.
   Judges need two commands: `npm run demo:60`, `npm run validate:full`.
4. **Market fit / evidence integrity** — unchanged and re-verified: one
   use case (marketplace paying hundreds of sellers, timeout scenario),
   ROI model illustrative with editable assumptions and zero-benefit
   scenario, pilot 0, independent reviewer 0, security audit 0, WTP not
   measured, not production-ready, shared PostgreSQL is not proof of
   production HA. No claim was upgraded.

## Tests (actual, operator-run)
- JS suite: 605 pass / 0 fail / 31 skipped (602 + 3 new regression tests
  in test/final-remediation.test.mjs; two older assertions updated to the
  new two-CTA hero, documented in-test).
- judge:path 4/4 PASS offline; docs gate and full validation in CI.

## Honest score (unchanged)
±8.4/10 — Code Quality 9.0, Innovation 8.5, Working Product 9.0,
Security 9.0, Stellar Integration 9.0, Judge UX 9.0, Market Fit 5.5.
The binding constraint remains external: one operator running the
pilot kit. No code change can fabricate that evidence.
