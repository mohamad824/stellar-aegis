# Ultimate security / supply-chain tooling — run record (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 291a3b8
timestamp: 2026-12-25
reproduction: cargo update
result: scanner and localhost pen-test run record in body (25 Dec 2026)
validation: operator-run
historical-reason: dated report (2026-12-25); kept as evidence, superseded by later reports where applicable
-->

One bounded pass with real prebuilt scanners plus a localhost REST
pen-test, run 2026-12-25 ~00:09–00:29 UTC against HEAD `291a3b8`
plus the then-uncommitted working tree of parallel agents. Files
those agents had modified (parity/fuzz/REST/observability work,
incl. `src/rest.mjs`, `src/engines/guard.mjs`, `.github/workflows/ci.yml`)
were **read only** in this pass; fixes below land only in files that
were clean at the time, everything else is reported, not edited.
A clean scanner result is "no known advisory matched", never a
supply-chain guarantee.

## Tools installed and verified

Prebuilt release binaries were downloaded to
`~/workspace/.tools/sec-tools/` (outside the repo) from the official
GitHub releases; every artifact's SHA-256 was checked against the
release's own checksums file before extraction — all matched.
Semgrep came from PyPI into a dedicated venv. cargo-audit/cargo-deny
were already present under `~/.cargo/bin`.

| Tool | Version | Source | Checksum |
|---|---|---|---|
| gitleaks | 8.30.1 | github.com/gitleaks/gitleaks v8.30.1 | SHA-256 vs release checksums ✓ |
| osv-scanner | 2.8.1 (osv-scalibr 0.5.4) | github.com/google/osv-scanner v2.8.1 | ✓ |
| syft | 1.58.0 | github.com/anchore/syft v1.58.0 | ✓ |
| grype | 0.124.0 | github.com/anchore/grype v0.124.0 | ✓ |
| trivy | 0.77.0 (vuln DB updated 2026-12-24) | github.com/aquasecurity/trivy v0.77.0 | ✓ |
| cosign | v3.1.7 | github.com/sigstore/cosign v3.1.7 | ✓ |
| semgrep | 1.190.0 | PyPI, venv | pip hash-checked install |
| cargo-audit | 0.23.0 | pre-existing `~/.cargo/bin` | — |
| cargo-deny | 0.22.3 | pre-existing `~/.cargo/bin` | — |
| node / npm | v24.22.1 / 10.9.4 | system | — |

## Scan results

| Check | Scope | Result |
|---|---|---|
| gitleaks `git` | 69 commits, 8.82 MB | 1 hit → false positive (below); clean after fix |
| gitleaks `dir` | working tree excl. node_modules/target/.git, 11.30 MB | same 1 hit; clean after fix |
| osv-scanner | package-lock (78 pkgs), rust/Cargo.lock (84) | 0 vulnerabilities |
| osv-scanner | contracts/aegis-anchor/Cargo.lock (214), rust/fuzz/Cargo.lock (10) | **contracts: 13 advisories (F1)**; fuzz: 0 |
| trivy fs (vuln,secret,misconfig) | all 4 lockfiles, also `--include-dev-deps` | 0 / 0 / 0 — but see blind spot in F1 |
| grype (on syft SBOM) | 355-component SBOM, DB built 2026-12-24 | 0 matches — same blind spot |
| syft SBOM | repo dir excl. node_modules, targets, rust/fuzz, .git | CycloneDX 1.7, 355 components (cargo 298, npm 43 production-tree — syft omits the 36 dev-only lockfile entries, github-actions 7, files) → `docs/sbom.cdx.json` |
| semgrep | p/javascript, p/typescript, p/security-audit, p/secrets, p/rust; 213 rules, 85 files | 1 INFO → false positive (below); 0 after annotation |
| cargo audit | rust/Cargo.lock, 85 deps, RustSec DB 1,691 advisories (2026-12-24) | 0 vulnerabilities, 0 warnings |
| cargo audit | contracts/aegis-anchor, 215 deps | **2 vulnerabilities + 11 warnings (F1)**, exit 1 |
| cargo audit | rust/fuzz/Cargo.lock, 12 deps | 0 / 0 |
| cargo deny check | rust/ (advisories, licenses, bans, sources) | all ok |
| npm audit | package-lock | **could not run** — registry audit endpoint returned `403 policy_denied` through this VM's egress proxy (see "Not done") |
| checksums | SBOM + manifests + lockfiles | `docs/SHA256SUMS`, `sha256sum -c` all OK |
| cosign | verify upstream syft checksums bundle; sign+verify own SBOM with ephemeral key | both `Verified OK` (see limits) |

Supply-chain observations that were already good: all 78 npm
lockfile entries carry `resolved` + `integrity`; no
pre/install/postinstall scripts in installed `node_modules`;
every GitHub Action in ci.yml/codeql.yml is pinned by full commit
SHA; dependabot watches actions/npm/rust weekly (contracts added
in this pass, below).

## Findings

### F1 — Soroban contract lockfile carries RustSec advisories (medium, transitive, no in-range patch)

`contracts/aegis-anchor/Cargo.lock` (soroban-sdk 26.1.1 tree, 215
deps) matches, per osv-scanner and cargo-audit:

- **RUSTSEC-2026-0387** crypto-bigint 0.5.5 — timing variability in
  constant-time operations; patched `>=0.7.6`.
- **RUSTSEC-2026-0620** curve25519-dalek 4.1.3 — AVX-512 scalar
  multiplication bug; patched `>=5.1.0`.
- 9× heapless 0.8.0 unsound warnings (RUSTSEC-2026-0574…0582) and
  2× unmaintained (chrono 0.4.46 RUSTSEC-2026-0543, paste 1.0.15
  RUSTSEC-2024-0436).

All are transitive through `soroban-env-host`/`soroban-sdk` host
code, not code this repo wrote, and the patched versions are major
bumps outside soroban-sdk 26's constraints, so there is no
`cargo update` fix today; the fix is a soroban-sdk major upgrade
when upstream ships one. Exposure is the host/test side and any
native binary linking env-host; the wasm guest does not link
env-host. Two process gaps mattered more than the advisories:
dependabot did not watch `/contracts/aegis-anchor` (fixed below),
and **trivy and grype both reported 0** on the same lockfile/SBOM
that osv-scanner and cargo-audit flag — their databases do not
surface these RUSTSEC entries. Keep at least one RustSec-native
scanner (cargo-audit/osv) in the gate; do not consolidate onto
trivy/grype alone. (Parallel CI work already made the contract
audit report-only with this rationale; that file was not touched
here.)

**Update 25 Dec 2026 (RUSTSEC fix pass):** soroban-sdk bumped
26.1.1 → 30.1.0 via Dependabot PR #5 (merged), contract tests
8/8, wasm rebuilt with stellar-cli 30.1.0 and redeployed to
testnet as `CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB`
(anchor tx ledger 6427279, verified live 12/12). Heapless
warnings are gone (227 deps, 2 unmaintained warnings left), but
RUSTSEC-2026-0387 and RUSTSEC-2026-0620 remain in the lockfile:
soroban-env-host 30.0.1 still pins the vulnerable host crates.
Both are cfg(not(wasm)) host/test-only and absent from the
deployed wasm graph, now gated in CI by cargo-deny with the
graph restricted to wasm32v1-none
(`contracts/aegis-anchor/deny.toml`). This is mitigation +
proof of non-exposure in the shipped artifact, not an upstream
patch; the finding stays open until soroban-env-host updates
elliptic-curve/ed25519-dalek. Ongoing monitoring (Dependabot,
CI/weekly audit gates, exit criteria) is recorded once in
`docs/TOOLS.md` "Findings and caveats" — not duplicated here.

### F2 — REST: no rate limiting, unbounded reservation growth within TTL (low–medium, known/documented)

Confirmed live: 300 bad-auth requests in 261 ms and 300 `/health`
in 260 ms, zero `429`s. The header comment in `src/rest.mjs`
already states there is no rate limiting and a gateway must sit in
front; this pass confirms it is real, including on the auth-failure
path (online key guessing is bounded only by key entropy — use a
long random key). Related: each authenticated `POST /v1/reserve`
retains records for the 24 h TTL with lazy expiry and no count
cap; a 2,000-step plan (437 KB body) reserved in 288 ms and
returned 448 KB. Repeated unique plans grow memory until TTL.
Fix belongs in the gateway (rate limit) and/or a reservation cap
in `src/rest.mjs`/`src/engines/guard.mjs` — both files were under
parallel modification, so reported only.

### F3 — REST: single shared bearer = single tenant; no ownership (low, by design)

With one shared `apiKey` there is no per-user identity, scope, or
ownership: a plan reserved as `reservedBy: "alice"` was gated to
`READY FOR HUMAN SIGNING` by a second caller presenting Alice's
reservation IDs, and `reservedBy` accepts any string (SQLi/XSS/CRLF
payloads were stored and echoed as inert JSON data). Fabricated or
missing reservation IDs correctly yield `DRAFT — DO NOT SIGN`, and
replaying an identical reserve correctly yields `409`, so the
anti-duplicate core holds; the gap is purely that reservation IDs
are bearer capabilities for anyone holding the shared key. Do not
share one key across mutually distrusting tenants.

### F4 — REST: missing hardening headers; reflected label in JSON (low)

Responses carry `content-type: application/json` and
`x-request-id`, but no `x-content-type-options: nosniff` and no
`cache-control: no-store`. The XSS probe string in `reservedBy`
was reflected unescaped inside the JSON body (the unknown-route
path probe was *not* reflected). With a correct JSON content type
this is not exploitable XSS in a modern browser, but `nosniff` is
one line in `src/rest.mjs` (parallel-modified; reported only).

### F5 — Duplicate `Authorization` header: first value wins (info)

Raw-socket probes: `good` then `bad` → 200; `bad` then `good` →
401. Node's HTTP parser collapses duplicate `authorization` to the
first value before the handler sees it, so the handler's
"duplicated header fails" contract only holds for direct handler
calls, not on the wire. Not exploitable without already knowing
the key; recorded so the contract is not overstated.

### F6 — Slow-body window is Node's 300 s default (info)

No explicit server timeouts are set (`requestTimeout` 300,000 ms,
`headersTimeout` 60,000 ms). 50 concurrent partial-body connections
did not affect `/health` (200 in 3 ms), but each stalled connection
can be held for five minutes. A gateway or explicit
`server.requestTimeout` closes this.

### False positives, confirmed and annotated

- gitleaks `generic-api-key` at `test/negative-auth.test.mjs:9` is
  the literal test fixture key, not a credential.
- semgrep `rust.lang.security.args.args` (INFO) at
  `rust/src/main.rs:190` is CLI subcommand dispatch; argv never
  authorizes anything.

## REST pen-test summary (localhost, ephemeral port, apiKey set)

45 + follow-up cases against `createAegisServer` on 127.0.0.1.
Passed (fail-closed / inert): no/wrong/query/body/Basic/double-space
credentials → 401; auth checked before body read (malformed JSON
and >1 MiB body without auth → 401, not 400/413); >1 MiB with auth
→ 413; nesting depth 60 → 400; array/empty body → 400; secret-shaped
Stellar key anywhere in body → 400; `__proto__` pollution attempt →
`Object.prototype` clean; SQLi strings in reserve/reconcile →
stored/echoed as data, no injection (memory store; Postgres stores
use `$n` placeholders throughout, verified by inspection — no live
Postgres was available to probe); unknown routes 404, wrong method
405, no `/v1/sign` or `/v1/submit` route exists; no CORS
`Access-Control-Allow-Origin` on preflight; duplicate
`Content-Length` (smuggling shape) → 400 from Node's parser;
trailing/double-slash and `..` paths do not reach unintended
routes; replayed reserve → 409; fabricated reservation → gate
refuses. Amplification inside the 1 MiB cap is linear and fast
(4,000-row reconcile 66 ms; 2,000-step reserve 288 ms). Findings
are F2–F6 above. Trailing-space Bearer returned 200 because HTTP
header parsing strips trailing whitespace before the handler —
not a server bug.

## Fixes applied in this pass (clean files only)

1. `test/negative-auth.test.mjs` — `gitleaks:allow` annotation on
   the fixture line; `.gitleaksignore` pins the one historical
   fingerprint (exact commit:file:rule:line) and `.gitleaks.toml`
   extends default rules excluding node_modules/target/.git.
   Re-run: `gitleaks git .` and `gitleaks dir .` both
   "no leaks found", exit 0. `node --test
   test/negative-auth.test.mjs` 6/6 pass.
2. `rust/src/main.rs` — `nosemgrep` annotation with rationale.
   Re-run: semgrep p/rust 0 findings; `cargo check` clean.
3. `.github/dependabot.yml` — added weekly cargo updates for
   `/contracts/aegis-anchor` (F1's unwatched surface). YAML
   validated.
4. `docs/sbom.cdx.json` (syft CycloneDX 1.7, 355 components) and
   `docs/SHA256SUMS` (SBOM + manifests + lockfiles;
   `sha256sum -c docs/SHA256SUMS` from repo root: all OK).
   Regenerate both whenever a lockfile changes; they are a dated
   snapshot, not a live attestation.

## Not done, and why

- **npm audit / npm audit signatures**: the registry audit
  endpoint is denied by this VM's egress proxy
  (`403 Forbidden … policy_denied`); signatures check timed out
  the same way. Compensated by osv-scanner + trivy + grype over
  the same lockfile (0 npm findings) and by CI, which runs
  `npm audit` on GitHub runners where the endpoint is reachable.
- **cargo-audit yanked-crate check**: registry requests timed out
  through the proxy; advisory matching itself completed against
  the fetched RustSec DB.
- **Cosign keyless signing of our own artifacts**: no OIDC
  identity is available in this VM and there is no release
  artifact to sign. What was proven: `cosign verify-blob` of
  syft's upstream sigstore bundle (`Verified OK`, identity
  `github.com/anchore/syft`, issuer token.actions.githubusercontent.com),
  and an ephemeral-key `sign-blob`/`verify-blob` round-trip over
  `docs/sbom.cdx.json` (`Verified OK`). The ephemeral private key
  and signature were deliberately **not** committed — a signature
  with no trust anchor proves nothing. Recommended: in CI, keyless
  `cosign sign-blob` the SBOM (and any release tarball) with the
  workflow identity, and publish the bundle beside it.
- **Semgrep Pro/registry-login rules**: no account; the five
  public packs above (213 rules) were the feasible ceiling.
- **Container image scan**: the repo has no Dockerfile/image, so
  trivy/grype image mode has no target; filesystem/SBOM mode was
  used instead.
- **Live Postgres SQLi / TLS / external DAST**: no database
  instance or TLS terminator exists in this repo to probe; SQL
  safety rests on placeholder inspection plus the inert-string
  probes. REST was tested on localhost only, as tasked.
- **Fixes in `src/rest.mjs` / `src/engines/guard.mjs` /
  `.github/workflows/ci.yml`** (F2/F4/F6 one-liners, contract-audit
  gating): those files carried uncommitted parallel-agent work;
  per instructions they were not edited. Apply after that work
  lands: add `x-content-type-options: nosniff` +
  `cache-control: no-store`, set explicit `requestTimeout`, and
  decide the rate-limit/reservation-cap policy at the gateway.

## Reproduce

```sh
# scanners (versions in the table above)
gitleaks git . && gitleaks dir .
osv-scanner scan source --lockfile package-lock.json \
  --lockfile rust/Cargo.lock \
  --lockfile contracts/aegis-anchor/Cargo.lock
trivy fs --scanners vuln,secret,misconfig \
  --skip-dirs node_modules,rust/target .
syft scan dir:. --source-name stellar-praesidium --source-version 0.2.0 \
  --exclude './node_modules/**' --exclude './rust/target/**' \
  --exclude './rust/fuzz/**' -o cyclonedx-json=docs/sbom.cdx.json
grype sbom:docs/sbom.cdx.json
semgrep scan --config p/javascript --config p/typescript \
  --config p/security-audit --config p/secrets --config p/rust \
  --metrics=off --no-git-ignore \
  --exclude node_modules --exclude rust/target \
  src bin scripts demo tools ts types test rust/src rust/tests
cargo audit --file rust/Cargo.lock
cargo audit --file contracts/aegis-anchor/Cargo.lock   # F1: exits 1
cargo deny --manifest-path rust/Cargo.toml check
sha256sum -c docs/SHA256SUMS
```
