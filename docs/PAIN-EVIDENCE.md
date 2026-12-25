# Pain evidence — payout failures on Stellar mainnet (public data)

<!-- docs-consistency: v1
status: current
commit: 33304b6
timestamp: 2026-12-25T12:38:00Z
reproduction: gh api -H 'Accept: application/vnd.github.raw' 'repos/mohamad824/stellar-settleback/contents/docs/daily-scan.md?ref=daily-scan'
result: operator-run daily-scan 23-25 Dec 2026 (154/94 local re-run/174/205 payout-relevant per 5,000); pilot 0, no users or testimonials claimed
validation: operator-run
-->

**Pilot 0. No users, no testimonials, no customer claims.** This page
only quantifies the problem from public ledger data anyone can refetch.
It is pain evidence, not adoption evidence.

## What the public data shows

Operator-run daily scan (SettleBack `daily-scan` branch; each row
labelled by how it was produced — scheduled GitHub Actions workflow
vs operator local re-run):

| generated (UTC) | source | scanned mainnet tx | failed | payout-relevant failures (filtered) |
|---|---|---|---|---|
| 2026-12-23T08:01Z | GitHub Actions workflow | 5,000 | 756 | 154 |
| 2026-12-23T08:25Z | operator local re-run (not the workflow) | 5,000 | 1,004 | 94 |
| 2026-12-24T09:24Z | GitHub Actions workflow | 5,000 | 2,201 (44.02%) | 174 |
| 2026-12-25T09:32Z | GitHub Actions workflow | 5,000 | 1,650 | 205 |

Latest window: ledgers 66179921–66179936 (2026-12-25T09:32Z scan);
previous workflow window ledgers 66162555–66162571
(2026-12-24T09:23–09:24Z). Payout-relevant = payment /
path-payment / create-account failures in the classes
`op_underfunded`, `op_no_destination`, `op_no_trust`, `op_line_full`,
`op_not_authorized`. Trading-offer failures (1,971 in the 24 Dec
window) and slippage guards are **excluded** — most mainnet failures
are trading bots, and this project does not claim them as payout
pain. An earlier unfiltered count (244) was corrected to 154 the
same day; the correction is published with the scan.

Source (public, refetchable):
`https://github.com/mohamad824/stellar-settleback/blob/daily-scan/docs/daily-scan.md`
and `data/daily-scan-history.json` on the same branch. Gatecheck runs
the companion scan on its own `daily-scan` branch. Label, stated
plainly: this is **operator-run daily-scan of public mainnet data**
across 23–25 Dec 2026 (three scheduled workflow results plus one
labelled operator local re-run). It is not a pilot, not a customer,
not independent validation, and not traction.

## Why this is operator pain, stated without inventing users

- Even after excluding trading noise, 94–205 payout-class failures
  appear in every 5,000-transaction mainnet window scanned. Each one
  is a recipient not paid, a support ticket, or a manual investigation
  for whoever sent it.
- The dangerous case is not visible in failure counts at all: a
  submission whose response is lost (UNKNOWN). Blind retry risks
  paying twice; doing nothing strands the recipient. That is the case
  Praesidium's recovery path is built for, demonstrated live in
  `live.html` and `docs/OPERATOR-100-TESTNET-20261225.md`.
- Preflight would have caught the predictable classes (`op_no_trust`,
  `op_underfunded`, `op_no_destination`) before signing; the scan
  definition is exactly those classes.

## Pilot kit — one command, still pilot 0

```sh
npm ci && npm run pilot
npm run pilot:self-service -- --network testnet --hash <your-64-hex-tx-hash>
```

One command, real engine, no network, no keys, nothing signed or
submitted: reserves a payout, proves the duplicate is refused, runs the
failure simulator, writes `pilot-result.md` to fill and publish. The
self-service check (`docs/SELF-SERVICE-PILOT.md`) instead takes an
operator's own transaction hash (or CSV) with an explicit
`--network testnet|public` and writes a CONFIRMED / FAILED / UNKNOWN /
HOLD recovery report (JSON + Markdown) from read-only Horizon lookups. A dry
run is **not** a pilot. A pilot is a real payout where Praesidium ran
before the operator's own signer, with the ledger hash published by
that operator. Until that exists, pilot count stays **0** everywhere
in this repository.
