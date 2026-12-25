# cargo-fuzz targets

Coverage-guided fuzzing for the Rust kernel parsers (evidence JSON,
amount parsing, payout shape). Requires the nightly toolchain:

```sh
cargo +nightly fuzz run evidence -- -max_total_time=60 -seed=714261
```

The stable-toolchain deterministic floor (fixed seed, fixed
executions) is `rust/tests/fuzz_bounded.rs` and runs in normal
`cargo test`. Corpus/artifacts/target are gitignored; a crash
artifact, if one ever appears, is a regression input to minimize
into `rust/tests/fuzz_bounded.rs`, not to commit raw.
