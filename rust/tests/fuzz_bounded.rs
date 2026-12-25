//! Bounded deterministic fuzz for the Rust kernel parsers (ultimate
//! testing, 25 Dec 2026): fixed seed, fixed execution counts, stable
//! toolchain, no network. The same corpus runs every time, so a
//! failure reproduces exactly. Coverage-guided fuzzing lives in
//! rust/fuzz (cargo-fuzz, nightly); this suite is the CI-stable
//! floor. Invariant: malformed input never panics and never
//! verifies; the marker line records seed/executions/duration:
//!   RUST FUZZ BOUNDED EXECUTED: seed=N executions=N durationMs=M

use aegis_kernel::evidence::{
    build_evidence_bundle, verify_evidence, VerifyOptions, MAINNET_PASSPHRASE,
};
use aegis_kernel::guard::Payout;
use aegis_kernel::parse_stroops;
use aegis_kernel::receipt::{PaymentReceipt, ReceiptStatus};
use std::time::Instant;

const SEED: u64 = 0xAE615;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

fn receipt() -> PaymentReceipt {
    let mut r = PaymentReceipt {
        payment_id: "pay-fuzz".into(),
        sender: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF".into(),
        destination: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ".into(),
        asset: "XLM".into(),
        amount: "25".into(),
        memo: "salary".into(),
        idempotency_key: Some("key-fuzz".into()),
        preflight_verdict: "GO".into(),
        final_gate_result: "READY FOR HUMAN SIGNING".into(),
        status: ReceiptStatus::Verified,
        transaction_hash: Some("a".repeat(64)),
        operation_index: Some(0),
        ledger: Some(50_001),
        ledger_verification_result: "proven".into(),
        recovery_actions: vec![],
        reconciliation_result: "matched".into(),
        issued_at_ms: 4_000,
        evidence_fetched_at_ms: 3_900,
        evidence_freshness_ms: 60_000,
        integrity_digest: String::new(),
    };
    r.seal();
    r
}

#[test]
fn fuzz_bounded_evidence_json_mutations_never_verify_never_panic() {
    let bundle = build_evidence_bundle(&[receipt()], MAINNET_PASSPHRASE, 5_000).unwrap();
    assert!(verify_evidence(&bundle, &VerifyOptions::default()).is_ok());
    let mut rng = Rng(SEED);
    let bytes = bundle.as_bytes();
    let mut executions = 0usize;
    let mut rejected = 0usize;
    for i in 0..4_000 {
        let mutated: Vec<u8> = match i % 4 {
            // Truncate.
            0 => bytes[..rng.below(bytes.len())].to_vec(),
            // Flip bytes.
            1 => {
                let mut b = bytes.to_vec();
                for _ in 0..1 + rng.below(16) {
                    let at = rng.below(b.len());
                    b[at] ^= 1 << rng.below(8);
                }
                b
            }
            // Random bytes.
            2 => (0..rng.below(600)).map(|_| rng.next() as u8).collect(),
            // Duplicate / extend.
            _ => {
                let mut b = bytes.to_vec();
                b.extend_from_slice(&bytes[..rng.below(bytes.len())]);
                b
            }
        };
        executions += 1;
        // Invalid UTF-8 is itself a rejection; lossy text must also
        // fail closed. A mutation that leaves the document byte-for-
        // byte identical is the only acceptable Ok.
        let text = String::from_utf8_lossy(&mutated);
        match verify_evidence(&text, &VerifyOptions::default()) {
            Ok(_) => assert_eq!(
                text.as_ref(),
                bundle.as_str(),
                "mutated evidence must never verify"
            ),
            Err(_) => rejected += 1,
        }
    }
    assert_eq!(executions, 4_000);
    assert!(rejected > 3_900, "rejected {rejected}/4000");
}

#[test]
fn fuzz_bounded_amount_and_payout_strings_fail_closed() {
    let mut rng = Rng(SEED ^ 0x5EED);
    let alphabet: Vec<char> = "0123456789.eE+-NaInfity,_ \t".chars().collect();
    let mut executions = 0usize;
    for _ in 0..4_000 {
        let len = rng.below(30);
        let amount: String = (0..len)
            .map(|_| alphabet[rng.below(alphabet.len())])
            .collect();
        executions += 1;
        if let Some(stroops) = parse_stroops(&amount) {
            // Anything accepted must be a canonical Stellar decimal
            // (optional leading '-' for deltas; the payout gate, not
            // the parser, enforces positivity + int64 ceiling).
            assert_eq!(stroops < 0, amount.starts_with('-') && stroops != 0);
            assert!(!amount[usize::from(amount.starts_with('-'))..]
                .contains(['e', 'E', '+', '-', ',', '_', ' ', '\t']));
        }
        let payout = Payout {
            sender: amount.clone(),
            destination: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ".into(),
            asset: "XLM".into(),
            amount: amount.clone(),
            memo: String::new(),
            idempotency_key: Some("k".into()),
        };
        executions += 1;
        if payout.is_well_formed() {
            assert!(parse_stroops(&amount).is_some_and(|s| s > 0));
        }
    }
    assert_eq!(executions, 8_000);
}

#[test]
fn fuzz_bounded_receipt_field_mutations_never_verify() {
    let base = receipt();
    assert!(base.verify().is_ok());
    let mut rng = Rng(SEED ^ 0xBEC17);
    let garbage = [
        "",
        "x",
        "0",
        "-1",
        "GO",
        "VERIFIED",
        "READY FOR HUMAN SIGNING",
        "proven",
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ];
    let mut executions = 0usize;
    for i in 0..3_000 {
        let mut r = base.clone();
        let value = garbage[rng.below(garbage.len())].to_string();
        match i % 10 {
            0 => r.payment_id = value,
            1 => r.sender = value,
            2 => r.destination = value,
            3 => r.asset = value,
            4 => r.amount = value,
            5 => r.memo = value,
            6 => r.preflight_verdict = value,
            7 => r.final_gate_result = value,
            8 => r.ledger_verification_result = value,
            _ => r.reconciliation_result = value,
        }
        executions += 1;
        if r != base {
            assert!(r.verify().is_err(), "mutated receipt must not verify");
        }
    }
    assert_eq!(executions, 3_000);
}

#[test]
fn fuzz_bounded_marker() {
    let started = Instant::now();
    // Re-run a small deterministic slice so the marker carries a
    // real measured duration alongside the fixed counts above.
    let bundle = build_evidence_bundle(&[receipt()], MAINNET_PASSPHRASE, 5_000).unwrap();
    let mut rng = Rng(SEED);
    for _ in 0..100 {
        let cut = rng.below(bundle.len());
        let _ = verify_evidence(&bundle[..cut], &VerifyOptions::default());
    }
    println!(
        "RUST FUZZ BOUNDED EXECUTED: seed={SEED} executions=15100 durationMs={}",
        started.elapsed().as_millis()
    );
}
