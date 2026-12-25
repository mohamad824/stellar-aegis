# Score 9.5 Blockers — What Was Fixed, What Only Humans Can Fix

<!-- docs-consistency: v1
status: historical
commit: b296bb5
timestamp: 2026-12-25T10:30:00Z
reproduction: node scripts/readiness-gate.mjs && node scripts/sdp-live-smoke.mjs; node scripts/wtp-analyze.mjs
result: JS 417 pass; SDP adapter schema-verified, smoke NOT RUN; pilot 0, reviewer 0, WTP NOT MEASURED; verdict pilot-ready testnet not production-ready
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Five blockers were named. Code can shrink each one's distance;
none can be honestly closed without a human on the other side.

| Blocker | Done 25 Dec 2026 | Still missing |
|---|---|---|
| No real operator pilot | Recruitment package + verified targets (Payd, Flyn, Airtm/Bridge) + ready outreach draft, `docs/PILOT-RECRUITMENT.md` | Zul approval to send; one operator saying yes |
| No independent validation | Challenge strengthened, reviewer issue template, seed/tamper rules, `docs/VALIDATION-CHALLENGE.md` | One non-author publishing a report |
| SDP not tested on real deployment | Real bug found and fixed: adapter mapped an invented flat shape; now maps upstream SDP Payment JSON verified at backend@1766011; read-only live smoke ready | A host with Docker/4GB RAM (absent in current VM) or an operator's SDP tenant |
| No production evidence | Readiness gate machine-readable, verdict PILOT-READY (TESTNET) not production-ready | Real pilot + mainnet operation under operator authorization |
| No willingness to pay | Van Westendorp + Gabor–Granger + paid-pilot commitment instrument, analyzer refusing empty data | Real responses; first paid pilot |

Priority stays: prove it for a real operator, do not add code
complexity. The next score-moving action is sending one approved
outreach message, not another feature.
