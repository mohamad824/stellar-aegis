# Evidence Provenance — where every claim's evidence came from

<!-- docs-consistency: v1
status: current
commit: 269fdfd
timestamp: 2026-12-25T20:36:00Z
reproduction: node scripts/evidence-manifest.mjs --verify && node scripts/docs-consistency.mjs
result: evidence manifest catalogues artifacts with sha256, commit, timestamp, environment, classification; stale hashes rejected by gate; pilot 0, independent reviewer 0
validation: operator-run
-->

Pilot 0, independent reviewer 0, not production-ready. Nothing in
this repository is independent evidence, and no artifact may be
labelled as if it were.

## The manifest

`docs/EVIDENCE-MANIFEST.json` is the single provenance record for
the evidence artifacts a judge is asked to trust. Each entry
carries:

- `path` and `sha256` of the artifact's exact bytes, plus `bytes`;
- `commit` — the commit the artifact itself records, or its
  last-touch commit when it records none (`commitSource` says which);
- `timestamp` — likewise recorded-in-artifact or last-touch
  (`timestampSource` says which); never silently upgraded;
- `environment` — where/how it was produced (testnet, one host, CI
  service, fixture), in words a reviewer can challenge;
- `classification` — exactly one of the closed vocabulary below;
- `validation: operator-run` on every entry;
- `proves` — the narrow claim the artifact supports, not the
  marketing version.

Regenerate after changing any catalogued artifact:

```bash
node scripts/evidence-manifest.mjs --generate
node scripts/evidence-manifest.mjs --verify   # exit 1 if stale
```

## Classification vocabulary (closed)

| Label | Meaning | Example |
|---|---|---|
| `REAL TESTNET` | Ledger facts from Stellar testnet, read back by hash/ledger | operator-100, judge E2E, SDP deployment payment |
| `LOCAL INTEGRATION` | Real engines/stores on one host or one CI server | CPU/PostgreSQL benchmarks, differential run |
| `SIMULATION` | Deterministic fixtures through production engines | sample bundle/receipt, mapping-only baseline |
| `MOCK` | Labelled test doubles (e.g. mock Horizon sources) | dual-Horizon unit tests (labelled in their reports) |
| `OPERATOR-RUN` | Operator-executed instrument/aggregation, no external party | final readiness, ceremony drill, metrics |

The label **INDEPENDENT is forbidden** in the manifest while the
independent reviewer count is 0. A file whose name contains
"independent" (the validation protocol/companion) is classified
OPERATOR-RUN: the name names the protocol a reviewer would follow,
not a reviewer who has run it.

## Stale-evidence rejection

`scripts/evidence-manifest.mjs --verify` recomputes every hash and
rejects: a changed artifact (hash/size mismatch), a missing
artifact, a catalogued artifact absent from the manifest, an
unknown or INDEPENDENT classification, a non-operator-run validation
field, missing commit/timestamp/environment, pilot/reviewer counts
other than 0, and a manifest generated from a commit that is not an
ancestor of HEAD (ancestry is enforced where full history exists —
the docs-consistency workflow checks out fetch-depth: 0; in a
shallow clone the hash checks still reject stale artifacts). The
docs-consistency gate
(`scripts/docs-consistency.mjs`, run in CI on every push) runs the
same verification, so stale evidence turns CI red instead of
drifting quietly behind newer claims.

## How to challenge an artifact

Pick any row: check the sha256 against the file, read the
environment, follow the hash/ledger to Horizon testnet or the
explorer for REAL TESTNET rows, and re-run the reproduction command
in the artifact's own report. A disagreement with evidence is a
successful validation outcome (docs/INDEPENDENT-VALIDATION.md).
