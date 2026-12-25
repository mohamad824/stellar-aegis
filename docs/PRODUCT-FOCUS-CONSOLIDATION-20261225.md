# Product Focus Consolidation — 25 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: dea2816
timestamp: 2026-12-25T10:40:00Z
reproduction: npm run demo:core && npm test && node scripts/docs-consistency.mjs
result: synchronized to anchor dea2816; JS 418 pass / 0 fail / 18 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Before: many named subsystems (Sentinel, Recovery Intelligence,
Proof Network, adapters) competing for attention. After: one
product, six core capabilities, one workflow VALIDATE → PROTECT →
RECOVER → PROVE. Inventory: docs/FEATURE-INVENTORY.md (CORE /
SUPPORTING / EXPERIMENTAL / REDUNDANT-consolidated). No module
deleted — dependency analysis showed each carries tested security
invariants; consolidation is at the product surface, API unchanged,
no security regression (full suite green). SDP is the primary
adapter (schema-verified, deployment NOT RUN); x402/MPP optional
mapping-only. Rust kernel retained for deterministic validation.
Market fit: instruments ready, pilot 0 (outreach to Flyn/Payd sent,
no reply), reviewer 0, WTP unmeasured — PMF not claimed.
Blockers unchanged: real operator, external reviewer, live SDP
tenant, production evidence, willingness to pay.
