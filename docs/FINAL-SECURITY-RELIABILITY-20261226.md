<!-- docs-consistency: v1
status: historical
commit: 3a6c643
timestamp: 2026-12-26T05:30:00Z
reproduction: node --test test/final-security-reliability.test.mjs; npm test; cargo test --manifest-path rust/Cargo.toml; npm run judge:path; RIVF_SEED=final-security-20261226 ./verify.sh; JS 569 pass / 0 fail / 31 skipped
result: dashboard XSS closed (safe-integer count + escaped fields), API key HTTPS-remote/HTTP-loopback only, G/M UX aligned, durable PostgreSQL fencing authority; pilot 0, independent reviewer 0, not production HA
validation: operator-run
historical-reason: dated stage report at anchor 3a6c643 (26 Dec 2026); superseded as current claim by anchor 9797949 truth audit, body preserved as dated evidence
-->

# Final security & reliability remediation — 26 Dec 2026

Anchor `3a6c643`. JS **569 pass / 0 fail / 31 skipped** (skipped =
PostgreSQL tests without a local server; they run in CI with
required EXECUTED markers, now 20). Rust 62 pass. judge:path 4/4.
Independent verifier `./verify.sh` fresh seed: RESULT PASS
(author-run reproducibility, not independent validation).

## 1. Dashboard XSS (data.count + full innerHTML audit)

`dashboard.html` interpolated `data.count` from the backend
response into `innerHTML` unescaped and unvalidated — a malicious
or compromised backend could smuggle HTML/JS via a string count.
Fixed in `assets/payment-demo.mjs`:

- `renderBackendPaymentsHtml(data)` rejects anything that is not
  `{ok:true, count: non-negative safe integer, payments: array of
  plain objects}` — `Number.isSafeInteger(data.count)` is
  mandatory; string/float/negative/NaN/huge counts render nothing.
- Every rendered field (reference, destination, amount, asset,
  status, reservedAt, hash) passes `escapeHtml`; non-string hash
  cannot crash or inject.
- Audit of all `innerHTML` in dashboard/compare/start/index:
  dashboard KPI labels/numbers and Horizon HTTP status now
  escaped; index verdict/head/ledger/status escaped and explorer
  href restricted to `https://`; start.html interpolates only
  internal counters and static strings; compare.html has no
  innerHTML. Regression tests use live payloads
  (`<img onerror>`, `<script>`) against the render function and
  assert no raw tag/handler survives.

## 2. API-key transport

`validateBackendUrl()` runs **before any fetch** — on refusal the
key never leaves the page:

- HTTPS: any host. Plain HTTP: loopback only (`localhost`,
  `127.0.0.0/8`, `::1`). Remote HTTP, other schemes
  (`javascript:`, `data:`, `ftp:`), malformed URLs, and embedded
  credentials (`user:pass@`) are refused with a plain-language
  reason. `localhost.evil.com` / `127.0.0.1.evil.com` refused.
- Key stays in page memory only: no localStorage/sessionStorage,
  no console logging, cleared on disconnect (asserted in tests).

## 3. G/M address UX

Hint, placeholder and error messages now match the validator:
**G… (56 characters) or muxed M… (69 characters)**, both
checksum-verified. Regression test builds a real muxed StrKey via
the Stellar SDK and asserts acceptance end-to-end.

## 4. Durable fencing authority (failover strengthening)

Automated failover was controller logic with an in-process
authority. Now `PostgresFencingAuthority`
(`src/stores/postgres-registries.mjs`) persists highest token,
fenced map and holder in PostgreSQL; every mutation is a
transaction under one advisory lock, so controllers on different
hosts sharing one database arbitrate in the database itself and
fencing state survives controller restart. The controller awaits
all authority calls, so in-process and PostgreSQL authorities are
interchangeable. CI marker `JS PG FENCING AUTHORITY EXECUTED`
(required, no silent skip): two instances race fences/epoch
advances — distinct strictly-increasing tokens, exactly one
holder per epoch, stale adoption/write refused, fresh instance
reads durable state.

Failover safety regressions added: stale epoch (cluster saw
higher) holds; quorum shortfall holds; observe/acks/promote
callback failures hold; split-brain fences all claimants and
promotes nobody; repeated ticks after promotion promote exactly
once.

**Honest HA boundary, unchanged:** durable authority is not
production HA. Observation, quorum acks and promote execution
remain injected callbacks — a real deployment still needs an
orchestrator executing fence/promote on real hosts,
quorum-replicated observation, synchronous replication or an
accepted data-loss window, and multi-host failure testing in
that environment. Writers must honour fencing tokens.

## 5. Regression evidence (actual runs, 26 Dec 2026)

- `npm test`: JS 569 pass / 0 fail / 31 skipped.
- `cargo test --manifest-path rust/Cargo.toml`: Rust 62 pass.
- `npm run judge:path`: 4/4 PASS.
- `./verify.sh` fresh seed: RESULT PASS (11 adversarial suites,
  blind 80/80 — author-run).
- Dashboard rendered in headless Chromium: KPIs, G/M hint and
  HTTPS rule present, no render errors. (Playwright/axe were run
  operator-side in the previous round — axe zero violations;
  no Playwright dependency exists in-repo, so no in-repo
  Playwright suite is claimed.)
- CodeQL + Docs Consistency + Pages: verified on the pushed
  commits in GitHub Actions (see final report for run links).

Pilot 0, independent reviewer 0, no security audit, WTP
unmeasured, not production-ready — unchanged and stated plainly.
