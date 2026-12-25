# Documentation Consistency Gate

<!-- docs-consistency: v1
status: current
commit: 958609f
timestamp: 2026-12-25
reproduction: node scripts/docs-consistency.mjs && node --test test/docs-consistency.test.mjs
result: gate results recorded below at introduction; CI re-runs on every push/PR
validation: operator-run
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
`TOP-5-READINESS-REPORT.md`, `TEST-RESULTS.md`). Living root
reference files (README, CLAIMS, ARCHITECTURE, SECURITY,
THREAT-MODEL, DEMO, DEPLOYMENT, LIMITATIONS) are out of scope: they
are not run reports and carry their own currency discipline.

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
