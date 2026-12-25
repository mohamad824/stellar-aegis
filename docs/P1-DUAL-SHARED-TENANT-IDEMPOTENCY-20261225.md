# P1 Dual Horizon, Shared Burn Registry, Tenant Isolation, Idempotency — 25 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: 298c04a
timestamp: 2026-12-25T04:38:54Z
reproduction: node --test test/p1-dual-shared-tenant-idempotency.test.mjs && npm test && npm run typecheck && npm run judge:path
result: P1 regression 15/15 pass; full JS suite 333 pass / 0 fail / 18 skipped (baseline 298c04a: 318/0/18); typecheck clean; judge:path 4/4; pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run report, not independent validation. Pilot 0,
independent reviewer 0, not production-ready — unchanged. Baseline
commit `298c04a` (P0); this report describes the P1 work built on it.
Video held by the operator — not uploaded. BUIDL not touched.

## Gaps found (verified in code before changing anything)

1. **Dual Horizon — single source.** Every ledger-evidence path read
   one Horizon origin (`horizon.stellar.org` /
   `horizon-testnet.stellar.org`). Timeout/404/partial evidence from
   that source already failed closed, but nothing corroborated the
   indexer view: a compromised/stale/misconfigured Horizon was
   trusted alone.
2. **Shared signing-burn registry — in-process only.** The envelope
   burn (`consumedEnvelopes` in `src/signing-gate.mjs`) was a
   module-level `Set`: each signer process (and each restart) had
   its own burn list. The P0 `FileApprovalReplayRegistry` persisted
   across restarts but was single-writer — two live instances over
   one file never saw each other's writes and last-writer-won.
3. **REST rate limit + tenant isolation — per-IP only, one key, one
   shared guard.** A 429 existed (per-IP, from earlier hardening),
   but there were no tenants: one shared bearer key, one shared
   Duplicate Guard, so any key holder saw/blocked every reservation,
   and one caller's burst consumed everyone's budget.
4. **Idempotency enforcement — payout-level only.** Sender +
   idempotency-key duplicate protection existed in the guard, but
   the HTTP layer had none: `POST /v1/reserve` (the only
   state-changing route) accepted requests with no idempotency key,
   a retry after a lost response got a guard 409 instead of the
   original result, and key-reuse-with-different-payload was
   indistinguishable.

## What was implemented

- `src/dual-horizon.mjs` — `fetchDualLedgerEvidence` /
  `settleWithDualLedgerProof`: the same transaction evidence is
  fetched in parallel from ≥2 **distinct-origin** Horizon sources
  (same host twice is refused as not independent; plaintext
  non-loopback bases refused) and must agree exactly on network,
  hash, ledger, successful, source account, memo/type, and the full
  operation list. Any field disagreement, or found-vs-not_found, is
  `source_disagreement`, state UNKNOWN/UNVERIFIED — the favourable
  source is never picked. One source timing out/unavailable is
  `source_unavailable`, labelled `HORIZON_UNAVAILABLE_STALE`, with
  **no silent fallback** to single-source evidence in dual mode.
  Both-404 agreement is `not_found`, still not proof.
  `fetchLedgerEvidence` gained a validated `baseUrl` option
  (pagination stays origin-pinned). Honest limit: two Horizons read
  the same ledger — this corroborates the indexer view, it is not a
  second consensus / SCP proof.
- `src/shared-registry.mjs` — cross-process file lock (O_EXCL
  lockfile, stale-lock breaking only on stable old mtime, timeout
  throws fail-closed) + atomic JSON writes, and
  `FileSigningBurnRegistry` / `MemorySigningBurnRegistry`
  (`{has, burn}`; conflict = already burned = refuse).
  `consumeSigningAuthorization(..., {burnRegistry})` records the
  burn in the shared registry before the wallet call; conflict and
  registry failure both refuse signing. `walletAdapter` passes a
  registry through. The P0 `FileApprovalReplayRegistry` was
  **extended, not duplicated**: `record`/`has` now re-read under the
  same lock, so live instances/processes share approval burns with
  no overwrite (same file format). Signing burns and approval burns
  keep separate files/formats so one can never masquerade as the
  other. Honest limit: one host / shared filesystem with atomic
  O_EXCL+rename (not NFS); multi-host needs a transactional store
  behind the same interface.
- `src/rest.mjs` tenants — `opts.tenants = {id: {apiKey, guard?,
  rateLimit?}}`: per-tenant bearer key, per-tenant isolated
  Duplicate Guard state, per-tenant rate-limit bucket (labelled
  429 `scope:'tenant'`, `TENANT_RATE_LIMITED`, `retryAfterMs` +
  `Retry-After` header; per-IP limiting remains as outer layer).
  Tenant identity derives only from the key; a disagreeing
  `X-Tenant-Id` is 403. Shared key across tenants, a shared guard
  with tenants, `apiKey`+`tenants` together, and empty/invalid
  tenant config all throw at construction. `assertRestExposure`
  accepts tenants as authentication for non-loopback binds. The
  server pre-authenticates tenant keys before body parse, as before.
- `src/rest.mjs` idempotency — `POST /v1/reserve` requires an
  `Idempotency-Key` header (400 `IDEMPOTENCY_KEY_REQUIRED` without
  one, fail-closed; duplicate header refused at the server). Scope
  is per identity (tenant/api-key/open) + route + key. Same key +
  same payload replays the stored response
  (`idempotentReplay:true`, no second reservation); same key +
  different payload is 409 `IDEMPOTENCY_CONFLICT`. In-memory records
  with TTL/max-entries (`opts.idempotency`; explicit `false` is the
  documented loopback-dev opt-out). Read/decision routes do not
  mutate and need no key. Honest limit: records do not survive a
  restart — after restart the Duplicate Guard's sender+key
  protection is the backstop (a retry then gets the guard 409, never
  a double reservation).
- Public exports + types updated (`src/index.mjs`,
  `types/aegis.d.ts`; file registries stay outside the browser-safe
  entry, like the P0 persistent modules). Existing REST tests were
  moved to the new contract (idempotency keys on reserve calls).

## Results (operator-run)

- Before: `npm test` at `298c04a` → **318 pass / 0 fail / 18 skipped**.
- P1 regression: `node --test
  test/p1-dual-shared-tenant-idempotency.test.mjs` → **15/15 pass**
  (agreeing sources settle; amount/ledger disagreement and
  found-vs-404 are UNKNOWN with the reservation untouched; one
  timeout = labelled UNKNOWN, no fallback; single/same-origin/
  plaintext sources refused pre-fetch; burn visible across instances
  and across a child process; pre-burned envelope refused at
  consume; registry failure fails closed; approval registry live
  instances share burns; tenant isolation incl. cross-tenant gate
  refusal; tenant config fail-closed; per-tenant 429 with the other
  tenant unaffected; idempotency missing/replay/conflict/per-tenant
  scope, incl. through the real HTTP server).
- After: `npm test` → **333 pass / 0 fail / 18 skipped** (+15).
  `npm run typecheck` clean. `npm run judge:path` 4/4 PASS.
- Pilot 0, independent reviewer 0, traction 0. Mock Horizon sources
  in tests are labelled fixtures, not live independent Horizons;
  no live dual-source run is claimed.
