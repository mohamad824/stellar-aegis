# Documentation Consistency Gate

<!-- docs-consistency: v1
status: historical
commit: 4fbcdfa
timestamp: 2026-12-25T06:13:06Z
reproduction: node scripts/docs-consistency.mjs && node --test test/docs-consistency.test.mjs
result: living sync set + semantic claim gate enforced against anchor 4fbcdfa; JS 344 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run gate, not independent validation. Pilot 0, independent
reviewer 0 — unchanged. This gate exists so a report can never
silently claim to describe the current code when it describes an old
commit, and so every report states who ran it.

## What is checked

Scope: every `docs/*.md` plus the root report list in
`scripts/docs-consistency.mjs` (`ARCHITECTURE-REVIEW.md`,
`AUDIT-BASELINE.md`, `COMPETITIVE-ADVANTAGE.md`,
`COMPETITIVE-ANALYSIS.md`, `SECURITY-GAP-ANALYSIS.md`,
`TOP-5-READINESS-REPORT.md`, `TEST-RESULTS.md`, and the living
sync set below: `SECURITY.md`, `CLAIMS.md`, `README.md`,
`DEMO.md`). Other living root reference files (ARCHITECTURE,
THREAT-MODEL, DEPLOYMENT, LIMITATIONS) remain out of scope: they
are not run reports and state no current test count. (SECURITY/
CLAIMS/README/DEMO were out of scope at introduction; that is
exactly how they drifted a stage behind while the gate stayed
green — see "Living sync set".)

Each in-scope file must carry, within its first 80 lines:

```
<!-- docs-consistency: v1
status: current | historical
commit: <7-40 hex chars>
timestamp: <ISO date or datetime>
reproduction: <command, or "n/a — <reason>" for non-report docs>
result: <actual result summary, or "n/a — <reason>">
validation: operator-run | independent
historical-reason: <required iff status is historical>
-->
```

Field semantics, stated honestly:

- `commit` is the baseline commit the report ran against when the
  report states one; otherwise the last commit that touched the file
  when the header was added. It is never a future or invented SHA.
- `timestamp` is the report's stated date/run timestamp when known;
  otherwise the last-touch commit time. Date-only means only the date
  was known — no time of day is invented.
- `reproduction` is the command that regenerates or re-runs the
  report where one exists; where the body records commands/evidence
  without a single command, the header says so instead of inventing
  one. `n/a — <reason>` is allowed only for non-report documents;
  report-like filenames (REPORT/RESULTS/VALIDATION/BENCHMARK/…)
  are rejected if they use it.
- `result` is a one-line summary or pointer to the actual results in
  the body. The gate does not re-run reports; the body remains the
  evidence.
- `validation` is `operator-run` for everything in this repo today,
  including files with "independent" in their name: those were
  separate operator-run agents, not external reviewers, and their
  bodies say so. `independent` is reserved for a reproduction
  published by someone outside the operator team.

## Stale = rejected

The gate exits 1 when any in-scope report:

1. is missing a header or any required field, or has an unknown /
   duplicate field or a bad enum value;
2. cites a `commit` that does not resolve or is **not an ancestor of
   HEAD** (a report about code that never landed, or a typo'd SHA);
3. is `current` and older than the threshold
   (`--max-age-days`, default **30 days**) — refresh it, or demote it
   to `historical` with a reason;
4. is `historical` without a `historical-reason`, or `current` with
   one (contradiction);
5. has a future timestamp, or uses `n/a` without a reason / in a
   report-like document.

`historical` reports are exempt from rule 3 only. Their commit is
still ancestry-checked: dated evidence is kept, bogus evidence is not.

## Living sync set (anti-stale, added 25 Dec 2026)

The ancestor rule above was not enough. At `4fbcdfa` the
TEST-RESULTS and INDEPENDENT-VALIDATION headers still cited
`3ebeb92` while their bodies claimed that commit's JS 344
results, SECURITY/CLAIMS still described `2c23fd5` / JS 336, the
CLAIMS burn claim foregrounded "in-process by default", and this
gate was green: a cited ancestor is not necessarily the latest
content commit, and stated counts were never compared.

The living sync set (`SYNC_DOCS` in the script: TEST-RESULTS,
docs/INDEPENDENT-VALIDATION, SECURITY, CLAIMS, README, DEMO,
docs/JUDGE-BRIEFING, docs/REVIEWER-RESULT-TEMPLATE, plus the machine-readable
docs/INDEPENDENT-VALIDATION.json) must now describe the
**anchor**: the newest commit reachable from HEAD that touches
product paths (`src/`, `rust/`, `contracts/`, `bin/`, `demo/`,
`ts/`, `types/`, `test/` except this gate's fixture test,
`scripts/` except this gate, `package*.json`, the demo HTML
pages). Documentation-only commits and gate-tooling commits
(this script, its fixture test, its workflow) do not move the
anchor. That asymmetry is the design: a docs-sync commit citing
the previous product commit stays valid after it lands and HEAD
moves past it, so the rule is satisfiable; the next product
commit moves the anchor and turns the gate red until a follow-up
sync commit re-cites it. A product commit cannot self-certify
in its own diff — docs in that diff citing its parent while
claiming its results are precisely the stale state rejected
here. Product first, docs sync second.

Checked per sync doc: header `status: current` and
`commit: <anchor>`; any body "synchronized … to `<sha>`" names
the anchor; the JS pass count equals the canonical count, taken
from the anchor subject `(JS N)` and/or the expected count in
`scripts/validate.mjs` (both present must agree, neither present
fails closed); header result and current headline(s) state that
count (TEST-RESULTS/INDEPENDENT-VALIDATION: first headline only,
later sections are dated history and are not rewritten; the
other sync docs: every JS headline); the JSON companion agrees
on `finalCommit` and `js-all` passed. Burn claims must state the
shipped form — duplicate-signing burn shared cross-process on
one host / shared filesystem via the locked file registry when
supplied, not multi-host, signing authorization itself
in-process — and stale foregrounding ("burn is in-process by
default" as the headline claim) is rejected. Pilot 0 and no
independent reviewer must remain stated. Dated historical
reports and hash-chained evidence are untouched by these rules;
stage reports (P0/P1/P2) keep citing their stage commits.

Known limit, stated plainly: the canonical count is an author
assertion tied to the anchor (subject/validate expectation),
cross-checked for agreement across every living surface; the
gate does not re-run the suite to recount it (CI's test job
does run the suite). Changing this gate's fixture-test *count*
changes the suite count and must be treated as a product change
(new anchor subject + docs sync); the anchor exclusion for the
fixture test covers assert-level edits only.

## Semantic claim gate (added 25 Dec 2026)

Headers and counts were still not meaning. After the sync rules
landed, SECURITY.md described the shipped operator key
rotation/revocation registry in its status paragraph and still
said "there is no key rotation/revocation registry yet" in
Evidence integrity; docs/INDEPENDENT-VALIDATION.json carried the
same stale sentence plus `product.currentCommit f051500`;
JUDGE-BRIEFING still called PostgreSQL multi-host behaviour
"simulated on one VM" after the physical two-VM run; README's
limits answer presented one-server simulation as the whole
PostgreSQL evidence. Every header cited the anchor and every JS
count was 344, so the gate was green over contradictory meaning.

`SEMANTIC_CLAIMS` in `scripts/docs-consistency.mjs` is the curated
registry of key claims at the anchor, each with its canonical
form (mechanism + honest limit), required patterns for docs that
state the claim, and contradiction phrasing rejected in every
living sync doc and the JSON companion:

| Claim | Canonical meaning |
|---|---|
| `key-registry` | Operator key rotation/revocation registry shipped: append-only hash-chained, pinned registry admin, proof of possession; operator-run ceremony drill with ephemeral keys run 25 Dec 2026 (19/19, testnet-anchored), not a production ceremony |
| `burn` | Duplicate-signing burn shared cross-process on one host/shared filesystem via the locked file registry when supplied; not multi-host |
| `signing-auth` | One-time signing authorization in-process only; a serialized verdict never authorizes signing elsewhere |
| `dual-horizon` | ≥2 distinct-origin sources must agree exactly; disagreement UNKNOWN/UNVERIFIED; no single-source fallback; corroborates the indexer view, not consensus; mock-source tests; live dual-source run recorded operator-run (docs/DUAL-HORIZON-LIVE-20261225.md) |
| `two-vm` | One operator-run physical two-VM chaos PASS (run 51739053477, verdict 16/16, standby 63/63, 3 partition cycles, fencing epoch, lostSyncAcked=0/10; strengthened over run 51722520659, 13/13); chassis/AZ anti-affinity not guaranteed; not a production multi-server deployment |
| `honest-status` | Pilot 0, independent reviewer 0, no security audit, not production-ready; Praesidium never signs/submits/custodies |
| `reviewer-package` | Ready for an independent party: one command (`npm run validate`), expected output (judge:path 4/4, JS 344, Rust 62), result template + publication checklist + `validation-report.json`; reviewer still 0 |

Contradiction scan is sentence-level: present-tense negation of a
shipped mechanism ("no … registry yet", "multi-host behaviour is
simulated on one VM") and positive upgrades of honest limits
("customer pilot: 1", "independent reviewer has validated", "is
production-ready", anti-affinity "guaranteed", dual-Horizon as
"consensus proof") fail with the claim id and the offending
sentence. Correctly negated forms pass; explicitly
historical/superseded sentences are exempt so dated history is
not rewritten. The JSON companion is checked the same way, plus
structured fields (`product.currentCommit` = anchor,
`honestStatus` pilot 0 / reviewer, validation, audit and
production deployment all false). This is a curated registry, not
NLP: shipping a mechanism or changing a limit requires adding it
here in the same change, or meaning can drift again.

Verified at introduction (25 Dec 2026, anchor `4fbcdfa`, JS 344):
the semantic gate **failed** on the pre-fix tree
(`checked=76 passed=18 exempt=49 failed=9` — SECURITY/JSON
key-registry contradictions, JUDGE-BRIEFING one-VM contradiction,
README one-server-only PostgreSQL evidence, JSON
`currentCommit f051500`, plus missing canonical claims in
README/JUDGE/DEMO/template/INDEPENDENT-VALIDATION/TEST-RESULTS)
and passes after the docs fix (`checked=76 passed=27 exempt=49
failed=0`). Fixture tests inject one contradiction per claim
class (plus JSON structured drift) inside the existing 8 test
cases, so the suite count stays 344; CI runs them in the
docs-consistency workflow on every push/PR.

Verified at introduction of the sync rules (25 Dec 2026,
anchor `4fbcdfa`, JS 344): the strengthened gate **failed** on
the pre-sync tree (`checked=76 passed=19 exempt=49 failed=8` —
TEST-RESULTS/INDEPENDENT-VALIDATION/JUDGE-BRIEFING header
`3ebeb92`/`badabf6` != anchor, SECURITY/CLAIMS/README/DEMO
headerless with JS 336 headlines and stale burn/status lines,
JSON `finalCommit f051500` / passed 336), and passes after the
sync commit that cites `4fbcdfa`. Fixture tests cover the stale
class directly (old-ancestor header + drifted count + stale
burn phrasing rejected; anchor-citing form accepted) inside the
existing 8 test cases, so the suite count itself stays 344.

## Historical exemption list

Dated root snapshot reports that predate this gate are exempted via
`HISTORICAL_EXEMPTIONS` in `scripts/docs-consistency.mjs`. Each entry
carries the same fields a header would (taken from the file's own
title/body and last-touch commit) plus its reason, and is validated
identically except for age. A real header in the file always takes
precedence over a list entry, so entries can be retired by pasting a
header. `TEST-RESULTS.md` is deliberately **not** exempt: it is the
living current results report and must carry a real header.

## Running it

```sh
node scripts/docs-consistency.mjs              # human-readable, exit 1 on any failure
node scripts/docs-consistency.mjs --json       # machine-readable
node scripts/docs-consistency.mjs --max-age-days 14
node --test test/docs-consistency.test.mjs     # fixture tests (temp git repos)
```

CI: `.github/workflows/docs-consistency.yml` runs the fixture tests
and the gate on every push/PR, with `fetch-depth: 0` so ancestry can
be proven. No `npm ci` — Node stdlib only.

Fixture tests cover: fresh current report passes; stale current
report rejected; historical report exempt from age but rejected
without a reason; non-ancestor commit rejected; missing header/fields
rejected; `n/a` rejected in report-like docs, allowed with reason in
reference docs; exemption-list entries validated like headers.

## State at introduction (25 Dec 2026, HEAD 958609f)

`node scripts/docs-consistency.mjs` at introduction:
**checked=62, passed=14, exempt=47, failed=1.** The 14 passes are the
living current docs (including this file); the 47 exemptions are 41
dated `docs/*.md` reports carrying `historical` headers plus the 6
root snapshots on the exemption list. The single failure is
`TEST-RESULTS.md`, which has no header yet. It is coordinator-owned;
paste this header under its title (values from its own body and
last-touch commit 958609f, verified against the gate) to reach
checked=62, passed=15, exempt=47, failed=0:

```
<!-- docs-consistency: v1
status: current
commit: 958609f
timestamp: 2026-12-25T01:55:00Z
reproduction: npm run validate
result: JS suite 281 pass / 0 fail / 16 skipped (25 Dec 2026); pilot 0, no independent reviewer
validation: operator-run
-->
```

Until that header lands, the gate and its CI workflow correctly fail
on exactly that one file. Fixture tests at introduction:
`node --test test/docs-consistency.test.mjs` — 8 pass / 0 fail.

## Adding a new report

Copy the header block above under the title, fill every field with
the actual baseline commit, date, reproduction command, result, and
who ran it. If it is a dated snapshot that will not be refreshed,
mark it `historical` with the reason on day one. If it must stay
current, expect the gate to fail 30 days after its timestamp until
it is refreshed — that failure is the point.
