# Rust testing tools — VM + CI (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 958609f
timestamp: 2026-12-25
reproduction: cargo nextest run --manifest-path rust/Cargo.toml
result: six Rust testing tools installed/wired into CI; caveats in body
validation: operator-run
historical-reason: dated report (2026-12-25); kept as evidence, superseded by later reports where applicable
-->

All six requested tools were installed on the VM as prebuilt
binaries (no source compilation) and are wired into CI via
`taiki-e/install-action` (pinned SHA, same as the existing
cargo-audit step). Nothing requested was unavailable; the caveats
at the bottom are the honest limits.

## Installed on the VM

Installer: `cargo-binstall 1.31.0` (prebuilt musl tarball from
GitHub releases), then:

```sh
cargo binstall -y --disable-strategies compile \
  cargo-nextest cargo-audit cargo-deny cargo-llvm-cov \
  cargo-mutants cargo-fuzz
rustup component add llvm-tools-preview        # for cargo-llvm-cov
rustup toolchain install nightly --profile minimal  # for cargo-fuzz
```

| Tool | Version | Run (bounded) | Observed result 25 Dec 2026 |
|---|---|---|---|
| cargo-nextest | 0.9.154 | `cargo nextest run --manifest-path rust/Cargo.toml` | 62 run, 62 passed, 0 skipped, 22.4s |
| cargo-audit | 0.23.0 | `cargo audit --no-yanked --file rust/Cargo.lock` | 1,691 advisories, 85 deps, 0 vulnerabilities |
| cargo-audit (contracts) | 0.23.0 | `cargo audit --no-yanked --file contracts/aegis-anchor/Cargo.lock` | 215 deps, **2 vulnerabilities** (below), 11 warnings |
| cargo-deny | 0.22.3 | `cargo deny --manifest-path rust/Cargo.toml check` (`rust/deny.toml`) | advisories/bans/licenses/sources ok |
| cargo-llvm-cov | 0.9.4 | `cargo llvm-cov --manifest-path rust/Cargo.toml --summary-only` | lines 81.59%, regions 79.11%, functions 87.45% (bin/main at 0% included; library-only lines ≈86.7%) |
| cargo-mutants | 27.1.0 | bounded slice, below | verdict.rs: 8 mutants |
| cargo-fuzz | 0.13.2 | `cargo +nightly fuzz run evidence --target x86_64-unknown-linux-gnu -- -max_total_time=30 -seed=714261` (in `rust/`) | 486,387 runs in 31s, no crash |
| rustc nightly | 1.103.0-nightly (2026-12-23) | minimal profile | installed in 2m17s |
| rustc stable | 1.100.1 | default toolchain | fmt/clippy/test gates |

## Bounded mutation slice

The full kernel lists **1,229 mutants**; at ~4s build+test each
that is hours, so the feasible bounded run is per-module:

```sh
cd rust && TMPDIR=$HOME/workspace/tmp-mutants \
  cargo mutants --file src/verdict.rs --timeout 120 \
  -- --test kernel --test top5_parity
```

First run: 5 caught, 2 missed, 1 unviable in 78s. Both missed
mutants replaced `Verdict::label` strings, which only the parity
suite asserted — and `parity_vectors`/`evidence_verifier` cannot
run inside the package copy cargo-mutants makes (they read
`../test-vectors` / `../docs`). Fix: label contract asserted in
`rust/tests/kernel.rs`; re-run: 7 caught, 1 unviable, 0 missed
in 54s. JS mutation (`npm run mutation`, 23 anchored
mutations) remains the broad mutation gate.

## CI wiring (`.github/workflows/ci.yml`)

- `rust-tools` job: install-action installs
  `nextest,cargo-deny,cargo-llvm-cov,cargo-mutants`; runs nextest,
  deny check, llvm-cov summary, and the bounded verdict mutants
  slice. cargo-audit already gates `rust/Cargo.lock` in the
  `dependency-audit` job.
- `rust-fuzz-nightly` job: nightly toolchain + install-action
  `cargo-fuzz`, 60s bounded run, seed 714261.
- The stable deterministic fuzz floor
  (`rust/tests/fuzz_bounded.rs`, `test/fuzz-bounded.test.mjs`)
  runs in the normal test jobs; coverage-guided fuzzing is the
  nightly job only, never claimed as part of `cargo test`.

## Findings and caveats (not hidden)

- **Contracts audit, 2 vulnerabilities**, both transitive through
  `soroban-sdk` host dependencies, no patched release inside the
  current line: `crypto-bigint 0.5.5` RUSTSEC-2026-0387 (timing
  variability; fix ≥0.7.6) and `curve25519-dalek 4.1.3`
  RUSTSEC-2026-0620 (AVX-512 scalar bug; fix ≥5.1.0). Update
  25 Dec 2026: soroban-sdk bumped 26.1.1 → 30.1.0 (Dependabot
  PR #5 merged, contract tests 8/8, contract redeployed to
  testnet `CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB`
  built with stellar-cli 30.1.0, anchor ledger 6427279 verified
  live). The bump removed the 9 heapless unsoundness warnings
  (lockfile 227 deps, 2 unmaintained warnings remain: chrono,
  paste) but did **not** close the 2 vulnerabilities: upstream
  soroban-env-host 30.0.1 still pins elliptic-curve 0.13 /
  ed25519-dalek 2.2. Both crates are `cfg(not(target_family =
  "wasm"))` host/test-only dependencies — the deployed
  wasm32v1-none artifact does not link them, proven by
  `cargo deny --manifest-path contracts/aegis-anchor/Cargo.toml
  check` (graph restricted to wasm32v1-none in
  `contracts/aegis-anchor/deny.toml`; full advisories/licenses/
  bans/sources check, gated in CI rust-tools) and by
  `cargo tree --locked --target wasm32v1-none` listing neither
  crate (nor soroban-env-host/ed25519-dalek/elliptic-curve).
  Residual exposure is host unit-test code only, on stable Rust
  without AVX-512 cfg (the curve25519-dalek advisory workaround).
  **Monitoring (canonical record for this finding; other docs
  point here):** Dependabot proposes weekly (Monday) cargo
  updates for `/contracts/aegis-anchor` (`.github/dependabot.yml`;
  PRs only, nothing auto-merges). CI `dependency-audit` runs
  `cargo audit` on the contract lockfile ignoring exactly
  RUSTSEC-2026-0387 and RUSTSEC-2026-0620, so any *new* advisory
  fails the build; `rust-security.yml` repeats that audit plus
  the wasm-graph cargo-deny weekly (Mon 03:23 UTC) so a fresh
  RustSec entry surfaces even with no push. Upstream watch:
  soroban-env-host's elliptic-curve (crypto-bigint ≥0.7.6 needs
  a newer elliptic-curve than 0.13) and ed25519-dalek
  (curve25519-dalek ≥5.1.0 needs ed25519-dalek >2.2) — i.e. a
  soroban-sdk release whose env-host drops both pins.
  **Exit criteria:** on every soroban-sdk bump (Dependabot PR or
  manual), run plain `cargo audit --file
  contracts/aegis-anchor/Cargo.lock` with no ignores; when it
  passes, delete both `--ignore` flags from `ci.yml` and
  `rust-security.yml` in the same change and close this finding.
  Never add a third `--ignore` without the same wasm-absence
  proof (cargo tree + cargo-deny on the wasm32v1-none graph)
  recorded here.
- `cargo audit` yanked-check timed out against the VM registry
  mirror; `--no-yanked` was used locally. CI runs plain
  `cargo audit` (yanked check included) on GitHub runners.
- cargo-fuzz defaults to the musl target, which is not installed;
  `--target x86_64-unknown-linux-gnu` is required on this VM.
- cargo-mutants builds in `$TMPDIR`; the VM `/tmp` is a 512MB
  tmpfs and the linker died with a bus error there. Point
  `TMPDIR` at disk (above) for local runs.
- Tool versions in CI float with install-action's latest; the
  table above is the VM-observed set, not a CI pin.
