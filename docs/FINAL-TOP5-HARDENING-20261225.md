# Final Top-5 hardening — Stellar Praesidium (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 666511d
timestamp: 2026-12-25T08:20:00Z
reproduction: ./verify.sh && npm run judge:path && npm run judge && npm run validate && npm run operator:100 && npm run chaos:multihost && npm run docs:check
result: JS 365 pass / 0 fail / 18 skipped; Rust 62/62; operator-100 PASS 100/100; chaos 38/38; pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run freeze audit at anchor `666511d`. Video held by Zul.
BUIDL **not submitted** — submit only after Zul preview + explicit
confirmation. Deadline 30 Dec 2026 03:00 WIB.

## Reproductions run 25 Dec 2026 (operator-run, not third-party)

| Command | Result |
|---|---|
| `./verify.sh` | PASS — adversarial 10/10, blind 80/80, signed report, commit printed |
| `npm run judge:path` | 4/4 PASS (local simulation labelled) |
| `npm run judge` | 8 PASS / 1 UNVERIFIED / 0 FAIL |
| `npm run validate` | PASS all 5 (JS 365, Rust 62; needs cargo on PATH) |
| `npm run operator:100` | PASS fresh run — 100/100 settled exactly once, 1 UNKNOWN resolved, 1 failed recovered, 1 duplicate rejected |
| `npm run chaos:multihost` | 38/38 PASS (one-host label; two-VM run 51722520659 separate) |
| `npm run docs:check` | PASS after sync (see CI) |

Testnet evidence re-verified read-only against Horizon testnet
25 Dec 2026: 76 recorded real hashes found (71 successful, 5 failed
on-chain as labelled), ledger/successful all matching. Not found, as
documented: 1 never-included `tx_too_late` envelope, 6 key-ceremony
certificate hashes that are synthetic fixtures (ledger 0 — now stated
here explicitly; they are not ledger transactions), 1 designed
absent-hash. Metadata gaps remain: several evidence JSONs lack a commit
field, friendbot ledgers omitted, operator-100 setup hashes not recorded.
Historical evidence files were not rewritten.

## Changes in this hardening (smallest, highest impact)

- Operator journey connected: `npm run operator -- payouts.csv --sender G...`
  CSV -> risk -> reserve -> unsigned XDR -> final gate -> report
  (docs/OPERATOR.md); offline stays DRAFT — DO NOT SIGN.
- Classify hardened: sender/memo/issuer/asset/overflow checks; missing
  idempotency key and duplicate intent are never signable; sample dataset
  uses 100 distinct recipients.
- Pilot: input validation (exit 2), explicit PASS/FAIL verdict, stable
  default key, refuses overwrite, Praesidium naming.
- Branding: CLI/MCP/demo/verify strings Praesidium; GitHub repo
  description corrected. Protocol identifiers (`aegis_*`, format strings,
  env, crate) deliberately unchanged so old evidence still verifies.
- package.json `main`/`exports`/`repository`/`homepage` — README import
  example now resolves. Stale numbers fixed (index chip, CLAIMS, BUIDL
  draft, LIMITATIONS anchor). Reviewer template gained RIVF section.

## BUIDL submission checklist (prepare only — do not submit)

- [x] Name: Stellar Praesidium (collision-checked; renamed from Aegis)
- [x] Repo: https://github.com/mohamad824/stellar-praesidium
- [x] Demo: https://mohamad824.github.io/stellar-praesidium/ ·
  judge https://mohamad824.github.io/stellar-praesidium/judge.html ·
  live https://mohamad824.github.io/stellar-praesidium/live.html
- [x] Description/tagline accurate; claims mapped in CLAIMS.md
- [x] Demo paths verified (judge:path, judge, live, verify.sh)
- [ ] Video link — **held by Zul, not attached, does not exist yet**
- [x] No broken local links found in freeze audit
- [ ] Zul final preview + explicit submit confirmation

## Competition readiness (honest)

Innovation 8 · Stellar relevance 8.5 · Technical execution 9 · Security 8.5 ·
Reliability 8 · Independent verifiability 9 · Market fit 5 · Usability 7 ·
Demo quality 8 · Submission completeness 6 (no video, not submitted).
Overall ≈ **7.7/10**. Top-5 estimate **10–20%** if video released and
BUIDL submitted before deadline; **0%** without submit. Pilot 0 and
independent reviewer 0 remain the ceiling — no code change fixes that.

Remaining P1: 13 weekly/manual workflows never run on a runner yet;
evidence JSON metadata schema inconsistent; live.html SDK CDN 13.3.0 vs
package 17.4.0 (bump only after compatibility test); Freighter path not
tested with a physical wallet. No P0 code issues found in freeze audit.
