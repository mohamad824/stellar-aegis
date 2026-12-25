# Production Readiness Gate — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: b296bb5
timestamp: 2026-12-25T10:30:00Z
reproduction: node scripts/readiness-gate.mjs
result: verdict PILOT-READY (TESTNET), NOT production-ready; five production criteria unmet and named
validation: operator-run
-->

Verdict: **PILOT-READY (TESTNET) — NOT production-ready.**
Run `node scripts/readiness-gate.mjs` for the machine-readable
gate. It cannot upgrade itself; production criteria flip only
when a human supplies the named evidence.

Proven (operator-run, reproducible): 100-payment testnet
workflow, 15/15 pilot-validation scenarios, duplicate protection
under PostgreSQL races, UNKNOWN recovery by hash without blind
reissue, offline Python verification with adversarial/blind suites.

Not proven, in the order they unblock a 9.5 score:
1. Real operator pilot — recruitment package ready
   (`docs/PILOT-RECRUITMENT.md`), outreach awaiting approval.
2. Independent validation — challenge open
   (`docs/VALIDATION-CHALLENGE.md`), reviewer count 0.
3. SDP deployment test — adapter field mapping verified against
   upstream SDP source schema (backend @1766011); live smoke
   ready (`scripts/sdp-live-smoke.mjs`), NOT RUN against a real
   tenant. Local deployment was assessed 25 Dec 2026 and is not
   feasible in the current VM: SDP requires Docker v20.10+ or
   Kubernetes/Helm and 4GB+ RAM for the full stack; this VM has
   no Docker/Go and ~0.3GB free RAM. Exact deployment path when
   a host exists: SDP `make setup` wizard (testnet) from
   https://github.com/stellar/stellar-disbursement-platform-backend
   then `SDP_BASE_URL=... SDP_API_TOKEN=... node scripts/sdp-live-smoke.mjs`.
4. Willingness to pay — instrument ready
   (`docs/WTP-VALIDATION.md`), NOT MEASURED, paid customers 0.
5. Production/mainnet operation — none; mainnet evidence is
   read-only pain data only.

Claiming production readiness before these flip would be false,
however strong the testnet evidence is.
