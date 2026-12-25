//! aegis-kernel CLI — the Rust decision kernel, runnable standalone.
//! Secure Every Payment. Recover Every Failure.
use aegis_kernel::diagnosis::{classify, is_payout_relevant_raw, recovery_decision, FailedOp};
use aegis_kernel::evidence::{network_passphrase, verify_evidence, VerifyOptions};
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
    let gate = verify_before_signing(&plan, &guard, &ids, &seqs, true, 1);
    println!("final gate bound+fresh: ok={} {}", gate.ok, gate.label);
    let unreserved = verify_before_signing(&plan, &guard, &[], &seqs, true, 1);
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

const USAGE: &str = "usage: aegis-kernel [demo|--version|verify-evidence <path|-> \
                      [--network mainnet|testnet|<passphrase>] [--expect-head <hex>] \
                      [--expect-count <n>]]";

/// Independent evidence verification: exported hash-chained receipts
/// (JSON bundle or JSONL) verified with no database. Exit 0 = valid,
/// 1 = evidence rejected, 2 = usage/IO error.
fn verify_evidence_cmd(args: &[String]) -> i32 {
    let Some(path) = args.first() else {
        eprintln!("{USAGE}");
        return 2;
    };
    let mut options = VerifyOptions::default();
    let mut rest = args[1..].iter();
    while let Some(flag) = rest.next() {
        let Some(value) = rest.next() else {
            eprintln!("missing value for {flag}\n{USAGE}");
            return 2;
        };
        match flag.as_str() {
            "--network" => options.expected_network = network_passphrase(value).to_string(),
            "--expect-head" => options.expected_head = Some(value.clone()),
            "--expect-count" => match value.parse::<usize>() {
                Ok(n) => options.expected_count = Some(n),
                Err(_) => {
                    eprintln!("--expect-count must be a non-negative integer\n{USAGE}");
                    return 2;
                }
            },
            other => {
                eprintln!("unknown flag {other}\n{USAGE}");
                return 2;
            }
        }
    }
    let input = if path == "-" {
        use std::io::Read;
        let mut buf = String::new();
        match std::io::stdin()
            .take(16 * 1024 * 1024 + 1)
            .read_to_string(&mut buf)
        {
            Ok(_) => buf,
            Err(e) => {
                eprintln!("cannot read evidence from stdin: {e}");
                return 2;
            }
        }
    } else {
        match std::fs::read_to_string(path) {
            Ok(contents) => contents,
            Err(e) => {
                eprintln!("cannot read evidence file {path}: {e}");
                return 2;
            }
        }
    };
    match verify_evidence(&input, &options) {
        Ok(summary) => {
            println!(
                "evidence OK: {} receipts, {} payments, {} verified, network {:?}, head {}",
                summary.receipts,
                summary.payments,
                summary.verified,
                summary.network,
                summary.head_digest
            );
            0
        }
        Err(reason) => {
            eprintln!("evidence REJECTED: {reason}");
            1
        }
    }
}

fn main() {
    // CLI subcommand dispatch only; argv never authorizes anything.
    let args: Vec<String> = std::env::args().skip(1).collect(); // nosemgrep: rust.lang.security.args.args
    match args.first().map(String::as_str) {
        Some("--version") => println!("aegis-kernel {}", env!("CARGO_PKG_VERSION")),
        Some("demo") | None => demo(),
        Some("verify-evidence") => std::process::exit(verify_evidence_cmd(&args[1..])),
        Some(other) => {
            eprintln!("unknown command {other}; {USAGE}");
            std::process::exit(2);
        }
    }
}
