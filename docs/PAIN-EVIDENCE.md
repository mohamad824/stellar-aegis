# Pain evidence — payout failures on Stellar mainnet (public data)

<!-- docs-consistency: v1
status: current
commit: 19b9692
timestamp: 2026-12-25T07:49:00Z
reproduction: gh api -H 'Accept: application/vnd.github.raw' 'repos/mohamad824/stellar-settleback/contents/docs/daily-scan.md?ref=daily-scan'
result: operator-run daily-scan of public mainnet data; pilot 0, no users or testimonials claimed
validation: operator-run
-->

**Pilot 0. No users, no testimonials, no customer claims.** This page
only quantifies the problem from public ledger data anyone can refetch.
It is pain evidence, not adoption evidence.

## What the public data shows

Operator-run daily scan (SettleBack `daily-scan` branch, GitHub Actions
workflow; definition and corrections published with the data):

| generated (UTC) | scanned mainnet tx | failed | payout-relevant failures (filtered) |
|---|---|---|---|
| 2026-12-23T08:01Z | 5,000 | 756 | 154 |
| 2026-12-23T08:25Z (operator local re-run, labelled) | 5,000 | 1,004 | 94 |
| 2026-12-24T09:24Z | 5,000 | 2,201 (44.02%) | 174 |

Latest window: ledgers 66162555–66162571 (2026-12-24T09:23–09:24Z).
Payout-relevant = payment / path-payment / create-account failures in
the classes `op_underfunded`, `op_no_destination`, `op_no_trust`,
`op_line_full`, `op_not_authorized`. Trading-offer failures (1,971 in
the latest window) and slippage guards are **excluded** — most mainnet
failures are trading bots, and this project does not claim them as
payout pain. An earlier unfiltered count (244) was corrected to 154
the same day; the correction is published with the scan.

Source (public, refetchable):
`https://github.com/mohamad824/stellar-settleback/blob/daily-scan/docs/daily-scan.md`
and `data/daily-scan-history.json` on the same branch. Gatecheck runs
the companion scan on its own `daily-scan` branch. Multi-day
consistency is not yet proven: exactly one successful scheduled
workflow result per project so far (24 Dec 2026), labelled as such.

## Why this is operator pain, stated without inventing users

- Even after excluding trading noise, ~100–175 payout-class failures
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
```

One command, real engine, no network, no keys, nothing signed or
submitted: reserves a payout, proves the duplicate is refused, runs the
failure simulator, writes `pilot-result.md` to fill and publish. A dry
run is **not** a pilot. A pilot is a real payout where Praesidium ran
before the operator's own signer, with the ledger hash published by
that operator. Until that exists, pilot count stays **0** everywhere
in this repository.
