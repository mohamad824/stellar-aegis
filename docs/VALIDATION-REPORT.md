# Validation report — author / CI / external / pilot / production

<!-- docs-consistency: v1
status: current
commit: 8b4afb7
timestamp: 2026-12-26T07:19:34.208Z
reproduction: npm run validate:independent -- --write
result: author operator-run + CI workflows present; external/pilot/production NOT_PROVEN (pilot 0, reviewer 0); demo A-G simulation re-run ok=true
validation: operator-run
-->

Generated 2026-12-26T07:19:34.208Z at commit `8b4afb724faf7b12c0730f2a47260f6ba3e53e10` by project operator (NOT an independent reviewer).
Machine-readable companion: docs/VALIDATION-RESULTS.json.
Aggregated from committed evidence + one offline demo A-G re-run. Author/CI evidence is not external validation; external, pilot, and production stay NOT_PROVEN until real evidence exists. Publish pass or fail.

| Category | Status | Evidence / how it changes |
|---|---|---|
| Author (operator-run) | PROVEN_OPERATOR_RUN | JS suite expected 569 pass (scripts/validate.mjs); demo A-G re-run ok=true (A:GO, B:RISKY, C:WILL FAIL, D:BLOCKED, E:UNKNOWN, F:SETTLED, G:REJECTED + UNVERIFIED), SIMULATION label; benchmark recorded 2026-12-25T19:44:41.033Z, zero errors=true |
| CI | WORKFLOWS_PRESENT_GREEN_VERIFIED_ON_GITHUB | 18 workflows in .github/workflows/; This aggregator does not assert a green run; check GitHub Actions for the commit above. Two-VM chaos run id is recorded in docs/DISTRIBUTED-RELIABILITY.json. |
| External (independent reviewer) | NOT_PROVEN | reviewer 0, no security audit. To change: someone other than the author clones, runs npm run validate, and publishes validation-report.json via docs/REVIEWER-RESULT-TEMPLATE.md (pass or fail) |
| Pilot (customer/operator) | NOT_PROVEN | external operators 0, willingness-to-pay not measured. To change: one external operator runs the self-serve testnet pilot kit (docs/PILOT-KIT.md) and publishes metrics/feedback; a dry run is not a pilot |
| Production | NOT_PROVEN | not production-ready, deployment not proven. To change: a real operator deployment on mainnet with published operational evidence; testnet proof is not production proof |

Clean-room reproduction: `git clone
https://github.com/mohamad824/stellar-praesidium && cd
stellar-praesidium && npm ci && npm run validate:independent --
--check` (plus `npm run validate` for the full suite). A pass by
the author is still author evidence. Pilot 0, independent
reviewer 0, not production-ready. Video held by Zul; BUIDL not
submitted.
