//! aegis-kernel CLI — the Rust decision kernel, runnable standalone.
//! Secure Every Payment. Recover Every Failure.
use aegis_kernel::diagnosis::{classify, is_payout_relevant_raw, recovery_decision, FailedOp};
use aegis_kernel::fee_bump::fee_bump_quote;
use aegis_kernel::gate::{verify_before_signing, Plan, PlanStep};
use aegis_kernel::guard::{DuplicateGuard, Payout, DEFAULT_TTL_MS};
use aegis_kernel::verdict::{aggregate, Finding, Severity};
use aegis_kernel::TAGLINE;
use std::collections::HashMap;

fn payout(key: &str) -> Payout {
    Payout {
        sender: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF".into(),
        destination: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ".into(),
        asset: "XLM".into(),
        amount: "5".into(),
        memo: "".into(),
        idempotency_key: Some(key.into()),
    }
}

fn demo() {
    println!("Stellar Aegis kernel (Rust) — {TAGLINE}");
    let findings = vec![Finding::new(
        "lookalike_issuer",
        Severity::WillFail,
        "issuer is not the canonical issuer for this asset code",
    )];
    println!(
        "verdict: {} (repair needed: {})",
        aggregate(&findings).label(),
        aggregate(&findings).needs_repair()
    );
    println!(
        "verdict clean: {} (GO is not a guarantee)",
        aggregate(&[]).label()
    );

    let mut guard = DuplicateGuard::new();
    let first = guard.reserve(
        payout("payroll-2026-12-emp1"),
        "operator",
        false,
        Some(DEFAULT_TTL_MS),
        0,
    );
    let dup = guard.reserve(
        payout("payroll-2026-12-emp1"),
        "operator-2",
        false,
        Some(DEFAULT_TTL_MS),
        1,
    );
    println!(
        "reserve first: {} | duplicate same sender+key reserved: {}",
        first.reserved, dup.reserved
    );

    let plan = Plan {
        steps: vec![PlanStep {
            step: 1,
            action: "sender_reissues_payments".into(),
            signer: payout("x").sender,
            has_xdr: true,
            blocked: None,
            sequence_used: Some(100),
            payouts: vec![payout("payroll-2026-12-emp1")],
        }],
    };
    let seqs: HashMap<String, i64> = [(payout("x").sender, 100)].into_iter().collect();
    let ids = vec![first.reservation_id.clone().unwrap()];
    let gate = verify_before_signing(&plan, &guard, &ids, &seqs, true);
    println!("final gate bound+fresh: ok={} {}", gate.ok, gate.label);
    let unreserved = verify_before_signing(&plan, &guard, &[], &seqs, true);
    println!(
        "final gate unreserved: ok={} {}",
        unreserved.ok, unreserved.label
    );

    println!(
        "diagnosis paymentNoDestination -> {} (payout-relevant: {}); manageSellOfferUnderfunded -> {} (payout-relevant: {})",
        classify("paymentNoDestination"),
        is_payout_relevant_raw("paymentNoDestination"),
        classify("manageSellOfferUnderfunded"),
        is_payout_relevant_raw("manageSellOfferUnderfunded")
    );
    let ops = vec![
        FailedOp {
            class: "op_no_destination".into(),
            op_type: "payment".into(),
            destination: Some("GDEST".into()),
            asset: Some("XLM".into()),
            amount: Some("5".into()),
        },
        FailedOp {
            class: "op_no_destination".into(),
            op_type: "payment".into(),
            destination: Some("GDEST".into()),
            asset: Some("XLM".into()),
            amount: Some("7".into()),
        },
    ];
    println!("recovery decision: {:?}", recovery_decision(&ops));
    let q = fee_bump_quote(1, 100, 0, true);
    println!(
        "fee bump replacing queued 1-op/100-stroop tx: required {} stroops",
        q.required_fee_stroops
    );
    println!("custody: none · keys: never enter Aegis · execution: none — unsigned XDR, human signer outside Aegis");
}

fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("--version") => println!("aegis-kernel {}", env!("CARGO_PKG_VERSION")),
        Some("demo") | None => demo(),
        Some(other) => {
            eprintln!("unknown command {other}; usage: aegis-kernel [demo|--version]");
            std::process::exit(2);
        }
    }
}
