//! Coverage-guided fuzz target (cargo-fuzz / libFuzzer, nightly):
//! the evidence JSON parser, amount parser and payout shape gate
//! must never panic on arbitrary bytes. Semantic invariants
//! (mutated evidence never verifies) are asserted by the stable
//! deterministic suite in rust/tests/fuzz_bounded.rs.
//!
//! Run bounded:  cargo +nightly fuzz run evidence -- \
//!                 -max_total_time=60 -seed=714261
#![no_main]

use aegis_kernel::evidence::{verify_evidence, VerifyOptions};
use aegis_kernel::guard::Payout;
use aegis_kernel::parse_stroops;
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let text = String::from_utf8_lossy(data);
    let _ = verify_evidence(&text, &VerifyOptions::default());
    let _ = parse_stroops(&text);
    let payout = Payout {
        sender: text.to_string(),
        destination: text.to_string(),
        asset: "XLM".into(),
        amount: text.to_string(),
        memo: String::new(),
        idempotency_key: Some(text.to_string()),
    };
    let _ = payout.is_well_formed();
    let _ = payout.fingerprint();
});
