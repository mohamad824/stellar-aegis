//! Benchmark: chain-entry hashing, identical inputs to demo/bench.mjs.
use aegis_kernel::assurance::*;
use std::collections::BTreeMap;
use std::time::Instant;
fn stats(name: &str, mut samples: Vec<f64>) {
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let n = samples.len();
    let med = samples[n / 2];
    println!(
        "{name} median_ms={med:.4} p95_ms={:.4} p99_ms={:.4} throughput_per_s={:.0}",
        samples[(n as f64 * 0.95) as usize],
        samples[(n as f64 * 0.99) as usize],
        1000.0 / med
    );
}
fn main() {
    // 100 iterations x 1000 chain hashes (same payload shape as JS)
    let mut samples = Vec::new();
    for _ in 0..100 {
        let t = Instant::now();
        let mut prev = GENESIS_HASH.to_string();
        for i in 0..1000i64 {
            let mut p = BTreeMap::new();
            p.insert("n".into(), Json::Int(i));
            prev = chain_entry_hash(i, &prev, "audit", &Json::Obj(p), 1766534400000 + i, None);
        }
        std::hint::black_box(prev);
        samples.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    stats("rust_chain_hash_1000", samples);
    let mut samples = Vec::new();
    for _ in 0..100 {
        let t = Instant::now();
        let mut acc = 0;
        for _ in 0..10000 {
            if aggregate_risk(&[FindingSeverity::Risky, FindingSeverity::Unverified])
                == RiskVerdict::Unverified
            {
                acc += 1;
            }
        }
        std::hint::black_box(acc);
        samples.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    stats("rust_aggregate_risk_10000", samples);
}
