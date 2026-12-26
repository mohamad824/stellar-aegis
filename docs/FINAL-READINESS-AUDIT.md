# Final readiness audit — Top-5 (26 Dec 2026, operator-run)

<!-- docs-consistency: v1
status: current
commit: a07e01d
timestamp: 2026-12-25T19:45:00Z
reproduction: npm run demo:a-g && npm run bench:critical -- --quick && npm run validate:independent -- --check && npm run docs:check
result: 10 readiness scores with evidence/weakness/reproduction/action; pilot 0, reviewer 0, video held, BUIDL not submitted; top-5 not guaranteed
validation: operator-run
-->

Operator-run self-audit, not independent validation. Pilot 0,
independent reviewer 0, no security audit, not production-ready.
Video held by Zul; BUIDL not submitted. Scores are judgement over
the cited evidence, capped where evidence is absent — a high code
score never substitutes for a missing pilot/reviewer/video.

| # | Dimension | Score /10 | Evidence | Weakness | Reproduction | Next action |
|---|---|---:|---|---|---|---|
| 1 | Innovation | 7 | Closed loop VALIDATE→PROTECT→RECOVER→VERIFY, duplicate guard + UNKNOWN recovery + ledger-bound receipts in one assurance layer (README.md, docs/CORE-WORKFLOW.md) | Components individually known; novelty is composition, judge may score it as integration | `npm run demo:a-g` | Lead with the UNKNOWN/duplicate failure story, not feature list |
| 2 | Stellar relevance | 8 | Real testnet evidence + Soroban anchor read-back, SDK XDR intent binding, SDP mapping (docs/TESTNET-EVIDENCE-10.json, docs/SDP-REAL-INTEGRATION-REPORT.md) | SDP not tested against a real operator stack; mainnet unused | `npm run demo:a-g -- --testnet` | One real SDP/operator integration run |
| 3 | Technical execution | 8 | JS suite + Rust kernel + parity, CI workflows, critical-path benchmark p50/p95/p99/throughput/memory/error recorded (docs/BENCHMARKS-CRITICAL.md: validate p50 28.9µs, guard 13.04µs, receipt seal+verify 137.72µs, 0 errors, env recorded) | Single-host benchmark; PG races one server in CI; no production load proof | `npm run bench:critical -- --quick && npm test` | Publish CI-green commit; keep benchmark dated, never extrapolate |
| 4 | Security | 7 | Fail-closed gates, tamper/replay rejection, key rotation/revocation registry, secret refusal (SECURITY.md, THREAT-MODEL.md) | No independent security audit; unsigned authorization in-process only; file burn/authorization registries one host/shared filesystem, not multi-host; PostgreSQL forms shared across hosts using the same PostgreSQL database, not proof of production HA | `npm run validate` | External reviewer/audit reproduction published pass-or-fail |
| 5 | Reliability / distributed | 7 | Two-VM chaos verdict 16/16 duplicate=0 (docs/DISTRIBUTED-RELIABILITY.json), PG races 8/32/100/200 in CI | Anti-affinity not guaranteed; async failover can lose a committed reservation; not production multi-host | `npm run reliability:distributed` | Production-shaped multi-host run with anti-affinity |
| 6 | Verifiability / reproducibility | 8 | One-command paths, machine-readable results, honesty invariants fail closed (docs/VALIDATION-REPORT.md, docs/VALIDATION-RESULTS.json) | All reproduction so far operator-run; external category NOT_PROVEN | `npm run validate:independent -- --check` | One independent party publishes validation-report.json |
| 7 | Market fit / applicability | 5 | Pain evidenced from public mainnet data 154/174/205 per 5,000 (docs/PAIN-EVIDENCE.md); self-serve pilot kit ready | Pilot 0, willingness-to-pay not measured, no customer (docs/MARKET-FIT-VALIDATION.md, docs/PILOT-METRICS.json) | `npm run pilot -- --help` | One external operator pilot report (docs/OPERATOR-PILOT-REPORT.md template) |
| 8 | UX / DX | 6 | Judge path, demo A-G one command with SIMULATION/TESTNET labels, dashboards, quickstart | No operator usability data; surface area large for a first-time judge | `npm run judge` | 60-second judge path first, depth second |
| 9 | Demo | 6 | Demo A-G covers GO/RISKY/WILL FAIL/BLOCKED/UNKNOWN/SETTLED/REJECTED+UNVERIFIED in one command; testnet counterparts recorded | Video held by Zul — judges may never run the command | `npm run demo:a-g` | Zul releases/records video showing the project working end-to-end |
| 10 | Submission readiness | 4 | BUIDL draft + evidence links ready (docs/BUIDL-DRAFT.md) | BUIDL not submitted: score is 0 on this dimension if the deadline passes unsubmitted | docs/BUIDL-DRAFT.md | Zul decides submit before 30 Dec 2026 03:00 WIB deadline |

## Reading

- Technical quality: strong for a hackathon entry (dimensions
  1–6 average ≈ 7.5/10, operator-run evidence).
- Competitiveness: credible contender; the binding constraints are
  not code — they are pilot 0, reviewer 0, video held, and BUIDL
  unsubmitted (dimensions 7, 9, 10).
- Top-5 readiness: **not guaranteed.** Closing dimensions 9–10 is
  entirely in Zul's hands (video + submit decision); dimension 7
  needs one external operator, which no amount of additional code
  replaces. Odds must be stated against the sampled field, not
  from these scores alone.

Signing scope (A/B/C): A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; this is not proof of production HA.
