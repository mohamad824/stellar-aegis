<!-- docs-consistency: v1
status: historical
commit: 3a6c643
timestamp: 2026-12-26T04:55:00Z
reproduction: node --test test/p0-p1-p2-dashboard-failover.test.mjs; axe-core + keyboard in headless Chromium (operator-run); JS 569 pass / 0 fail / 31 skipped
result: StrKey checksum dashboard, demo UNKNOWN vs real Horizon investigation, axe zero violations, authenticated dashboard backend, automated failover fencing epoch; payment-type expansion skipped per Zul; pilot 0, independent reviewer 0, not production HA
validation: operator-run
historical-reason: dated stage report at anchor 3a6c643 (26 Dec 2026); superseded as current claim by anchor 9797949 truth audit, body preserved as dated evidence
-->

# P0/P1/P2 — Dashboard trust, accessibility, backend, failover (26 Dec 2026)

## P0 — mandatory

- **StrKey checksum for real.** The dashboard previously accepted any
  `G` + 55 base32 characters. `assets/payment-demo.mjs` now imports the
  production `strKeyKind` from `src/validate.mjs` (RFC4648 base32 +
  CRC16-XModem, parity-tested against the Stellar SDK): checksum-valid
  account (G…) and muxed (M…) addresses pass; single-character typos,
  shape-only fakes (`G` + 55×`A`), lowercase, secret seeds (S…, with an
  explicit never-paste warning) and contract ids (C…) are rejected with
  plain-language reasons. Demo dataset recipients and the "Fill demo
  address" button now use checksum-valid test vectors.
- **Demo UNKNOWN ≠ Horizon investigation.** The recovery section is two
  clearly separated cards: a SIMULATION investigation with pretend
  evidence (no network call, stated), and a REAL TESTNET investigation
  that queries Horizon by transaction hash. `investigateHorizonTransaction`
  returns settled / failed / **inconclusive** — 404, network failure,
  HTTP error, malformed JSON and hash mismatch are all inconclusive and
  never upgraded to paid; nothing is resent.
- **Dangerous-input and network-failure tests**
  (`test/p0-p1-p2-dashboard-failover.test.mjs`): script/HTML injection,
  control characters, exponent/hex/overflow amounts, secret/contract
  addresses; Horizon down/404/500/malformed/mismatch with a mock fetch.
  Dashboard escaping uses the tested `escapeHtml` helper.
- **Simulation claim audit.** KPI labels now read "Verified in demo"
  etc.; demo investigation wording says "pretend ledger evidence";
  every simulated result carries the SIMULATION label next to it.

## P1

- **axe accessibility:** axe-core run in headless Chromium against
  dashboard, compare, start and index pages. Three findings fixed
  (empty table headers ×2, heading order on index); re-run: **zero
  violations on all four pages**. Operator-run, not an external audit.
- **Keyboard + dialog, verified in Chromium:** first Tab lands on
  skip link; checksum error shown without opening the confirm dialog;
  dialog opens with the safe choice (Cancel) focused; Escape closes;
  Enter on confirm shows the labelled result. Screenshot:
  `docs/ux/dashboard-p0-390.png`.
- **Guided scenario:** one marketplace payout from validation through
  duplicate block, typo guard, UNKNOWN recovery to settlement
  evidence — computed by `runDemoScenario()` from the demo logic,
  every step labelled SIMULATION.
- **Compare page:** `compare.html` — Praesidium vs SDP vs Horizon on
  one page; complements both, replaces neither.

## P2 — dashboard backend + automated failover (payment types skipped)

Zul instructed 26 Dec 2026: payment-type expansion (path payment /
create-account) is **skipped, not implemented**. Settlement
verification remains scoped to classic payment operations, stated
plainly; the other two P2 items were done in their safe form:

- **Real authenticated dashboard backend.** New `GET /v1/payments`
  on the existing REST surface: bearer API key (constant-time
  comparison) or per-tenant keys with tenant-isolated guard state;
  sanitized reservation listing (`guard.listReservations()`, memory /
  file / SQLite stores; stores without listing return 503, never
  fabricated rows). CORS is an exact-origin allowlist
  (`PRAESIDIUM_CORS_ORIGINS`), no wildcard, no reflected origin.
  The dashboard "Connect a real backend" card sends the key only to
  the entered address, keeps it in page memory only (never stored),
  labels results REAL BACKEND, and shows honest Unavailable on
  failure — demo data is never substituted. Non-loopback bind
  without an API key still refuses to start; production mode still
  refuses weak configuration.
- **Automated failover, safe version.** `src/auto-failover.mjs`:
  flap protection (N consecutive unhealthy observations), fence the
  old primary once (monotonic fencing epoch bump), collect quorum
  acknowledgements, re-observe, promote only when `planFailover()`
  returns PROMOTE, adopt the holder at the fencing epoch, then
  verify exactly one writer (old primary rejected, new holder
  accepted). Split-brain (multiple primaries) fences all claimants
  and promotes nobody. Unsafe cases hold with named blockers.
  **HA boundary, honest:** controller logic with injected callbacks,
  tested in-process. Not production HA proof — a real deployment
  still needs a shared durable fencing authority, quorum-replicated
  observation, an orchestrator executing fence/promote on real
  hosts, and multi-host failure testing there. Writers that ignore
  fencing tokens are outside the guarantee.

## Limits that remain

Pilot 0, independent reviewer 0, no security audit, WTP unmeasured,
production HA unproven, MPP mapping-only. Video held, BUIDL not
submitted.
