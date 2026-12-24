use aegis_kernel::diagnosis::*;
use aegis_kernel::fee_bump::fee_bump_quote;
use aegis_kernel::gate::*;
use aegis_kernel::guard::*;
use aegis_kernel::verdict::*;
use aegis_kernel::{format_stroops, parse_stroops, TAGLINE};
use std::collections::HashMap;

const SRC: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DST: &str = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ";

fn pay(sender: &str, key: Option<&str>) -> Payout {
    Payout {
        sender: sender.into(),
        destination: DST.into(),
        asset: "XLM".into(),
        amount: "5".into(),
        memo: "salary".into(),
        idempotency_key: key.map(|k| k.into()),
    }
}

#[test]
fn tagline_exact() {
    assert_eq!(TAGLINE, "Secure Every Payment. Recover Every Failure.");
}

#[test]
fn verdict_aggregation() {
    assert_eq!(aggregate(&[]), Verdict::Go);
    assert_eq!(
        aggregate(&[Finding::new("x", Severity::Risky, "r")]),
        Verdict::Risky
    );
    assert_eq!(
        aggregate(&[
            Finding::new("x", Severity::Risky, "r"),
            Finding::new("op_no_trust", Severity::WillFail, "w"),
        ]),
        Verdict::WillFail
    );
    assert!(!Verdict::Go.needs_repair());
    assert!(Verdict::WillFail.needs_repair());
}

#[test]
fn guard_hard_key_blocks_same_sender_allows_other_sender_and_new_period() {
    let mut g = DuplicateGuard::new();
    assert!(g.reserve(pay(SRC, Some("2026-12")), "op", false, Some(DEFAULT_TTL_MS), 0).reserved);
    // same sender + same key: hard block
    assert!(!g.reserve(pay(SRC, Some("2026-12")), "op2", false, Some(DEFAULT_TTL_MS), 1).reserved);
    // next period, new key: legitimate recurring payout passes
    assert!(g.reserve(pay(SRC, Some("2027-01")), "op", false, Some(DEFAULT_TTL_MS), 2).reserved);
    // same key, different sender: different payment
    assert!(g.reserve(pay("GOTHER", Some("2026-12")), "op", false, Some(DEFAULT_TTL_MS), 3).reserved);
}

#[test]
fn guard_similarity_without_key_warns_never_hard_blocks() {
    let mut g = DuplicateGuard::new();
    assert!(g.reserve(pay(SRC, None), "op", false, Some(DEFAULT_TTL_MS), 0).reserved);
    let second = g.reserve(pay(SRC, None), "op", false, Some(DEFAULT_TTL_MS), 1);
    assert!(!second.reserved);
    assert!(matches!(second.check, Check::NeedsConfirmation { similar: 1, .. }));
    // explicit operator confirmation lets the recurring payout through
    assert!(g.reserve(pay(SRC, None), "op", true, Some(DEFAULT_TTL_MS), 2).reserved);
}

#[test]
fn guard_settled_never_released_never_expires() {
    let mut g = DuplicateGuard::new();
    let r = g.reserve(pay(SRC, Some("k")), "op", false, Some(1000), 0);
    let id = r.reservation_id.unwrap();
    assert_eq!(g.mark_settled(&id, "abc"), SettleOutcome::Settled);
    assert_eq!(g.release(&id), ReleaseOutcome::Settled);
    // far past TTL: settled still blocks
    assert!(matches!(g.check(&pay(SRC, Some("k")), 10_000_000), Check::Blocked { .. }));
    assert_eq!(g.mark_settled(&id, "abc"), SettleOutcome::AlreadySettled);
    assert_eq!(g.release("nope"), ReleaseOutcome::Unknown);
}

#[test]
fn guard_reservation_lease_expires() {
    let mut g = DuplicateGuard::new();
    assert!(g.reserve(pay(SRC, Some("k")), "op", false, Some(1000), 0).reserved);
    assert!(matches!(g.check(&pay(SRC, Some("k")), 500), Check::Blocked { .. }));
    // after TTL the lease no longer blocks
    assert!(g.reserve(pay(SRC, Some("k")), "op", false, Some(1000), 2000).reserved);
}

fn plan_with(payout: Payout, sequence: i64, has_xdr: bool) -> Plan {
    Plan {
        steps: vec![PlanStep {
            step: 1,
            action: "sender_reissues_payments".into(),
            signer: SRC.into(),
            has_xdr,
            blocked: None,
            sequence_used: Some(sequence),
            payouts: vec![payout],
        }],
    }
}

#[test]
fn gate_requires_binding_fresh_sequence_and_xdr() {
    let mut g = DuplicateGuard::new();
    let r = g.reserve(pay(SRC, Some("k")), "op", false, Some(DEFAULT_TTL_MS), 0);
    let id = r.reservation_id.unwrap();
    let seqs: HashMap<String, i64> = [(SRC.into(), 100)].into_iter().collect();

    let ok = verify_before_signing(&plan_with(pay(SRC, Some("k")), 100, true), &g, &[id.clone()], &seqs, true);
    assert!(ok.ok && ok.bound);
    assert_eq!(ok.label, "READY FOR HUMAN SIGNING");

    // unreserved plan never passes
    let un = verify_before_signing(&plan_with(pay(SRC, Some("k")), 100, true), &g, &[], &seqs, true);
    assert!(!un.ok && !un.bound);

    // stale sequence fails
    let stale = verify_before_signing(&plan_with(pay(SRC, Some("k")), 99, true), &g, &[id.clone()], &seqs, true);
    assert!(!stale.ok && stale.stale_steps == vec![1]);

    // step without XDR fails and is DRAFT
    let draft = verify_before_signing(&plan_with(pay(SRC, Some("k")), 100, false), &g, &[id.clone()], &seqs, true);
    assert!(!draft.ok);
    assert_eq!(draft.label, "DRAFT — DO NOT SIGN");

    // failed gate releases reservations so a rebuilt plan can reserve again
    assert_eq!(g.release_plan(&[id]), 1);
    assert!(g.reserve(pay(SRC, Some("k")), "op", false, Some(DEFAULT_TTL_MS), 1).reserved);
}

#[test]
fn diagnosis_classification_and_payout_filter() {
    assert_eq!(classify("paymentNoDestination"), "op_no_destination");
    assert_eq!(classify("manageSellOfferUnderfunded"), "op_underfunded");
    assert_eq!(classify("changeTrustNoIssuer"), "op_no_issuer");
    assert_eq!(classify("paymentSuccess"), "success");
    assert_eq!(classify("somethingNew"), "unknown");
    // trading underfunded is not payout pain
    assert!(is_payout_relevant_raw("paymentUnderfunded"));
    assert!(!is_payout_relevant_raw("manageSellOfferUnderfunded"));
    assert!(!is_payout_relevant_raw("manageBuyOfferUnderfunded"));
}

#[test]
fn recovery_aggregates_claimable_and_reissues() {
    let op = |class: &str, amount: &str| FailedOp {
        class: class.into(),
        op_type: "payment".into(),
        destination: Some(DST.into()),
        asset: Some("XLM".into()),
        amount: Some(amount.into()),
    };
    let actions = recovery_decision(&[
        op("op_no_destination", "5"),
        op("op_no_destination", "7"),
        op("success", "3"),
    ]);
    assert!(actions.contains(&RecoveryAction::SenderParksClaimable {
        destination: DST.into(),
        asset: "XLM".into(),
        amount: "12.0000000".into(),
        payments: 2,
    }));
    // healthy rolled-back payment reissued; parked ones excluded
    assert!(actions.contains(&RecoveryAction::SenderReissues { payments: 1, chunks: 1 }));
}

#[test]
fn recovery_unknown_class_escalates() {
    let actions = recovery_decision(&[FailedOp {
        class: "unknown".into(),
        op_type: "payment".into(),
        destination: Some(DST.into()),
        asset: Some("XLM".into()),
        amount: Some("1".into()),
    }]);
    assert!(matches!(actions[0], RecoveryAction::Escalate { .. }));
}

#[test]
fn fee_bump_replace_by_fee_ten_x() {
    let q = fee_bump_quote(1, 100, 0, true);
    assert_eq!(q.total_ops, 2);
    assert_eq!(q.required_fee_stroops, 2000); // ceil(10*100*2/1)
    let fresh = fee_bump_quote(1, 100, 0, false);
    assert_eq!(fresh.required_fee_stroops, 200);
    assert_eq!(fee_bump_quote(100, 10_000, 5, true).fee_stroops, 101_000);
}

#[test]
fn stroops_parse_format() {
    assert_eq!(parse_stroops("12.5"), Some(125_000_000));
    assert_eq!(parse_stroops("0.0000001"), Some(1));
    assert_eq!(parse_stroops("1.00000001"), None);
    assert_eq!(parse_stroops("abc"), None);
    assert_eq!(format_stroops(120_000_000), "12.0000000");
}

#[test]
fn gate_missing_sequence_metadata_fails_closed_unverified() {
    // Audit 24 Dec 2026 P0: XDR without sequence_used must not pass.
    let mut g = DuplicateGuard::new();
    let r = g.reserve(pay(SRC, Some("k")), "op", false, Some(DEFAULT_TTL_MS), 0);
    let id = r.reservation_id.unwrap();
    let seqs: HashMap<String, i64> = [(SRC.into(), 100)].into_iter().collect();
    let mut plan = plan_with(pay(SRC, Some("k")), 100, true);
    plan.steps[0].sequence_used = None;
    let v = verify_before_signing(&plan, &g, &[id.clone()], &seqs, true);
    assert!(!v.ok);
    assert_eq!(v.label, "DRAFT — DO NOT SIGN");
    assert_eq!(v.unverified_steps, vec![1]);
    assert_eq!(v.stale_steps, vec![1]);
    assert!(v.reasons.iter().any(|r| r.contains("UNVERIFIED")));
    // signer sequence not fetched at all: also unverified, fail-closed
    let v2 = verify_before_signing(&plan_with(pay(SRC, Some("k")), 100, true), &g, &[id], &HashMap::new(), true);
    assert!(!v2.ok && v2.unverified_steps == vec![1]);
}

#[test]
fn recovery_reissue_allowlist_unknown_never_reissued() {
    // Audit 24 Dec 2026 P0: unknown/ambiguous classes manual review only.
    let op = |class: &str| FailedOp {
        class: class.into(),
        op_type: "payment".into(),
        destination: Some(DST.into()),
        asset: Some("XLM".into()),
        amount: Some("1".into()),
    };
    for class in ["unknown", "op_contract_trapped", "op_bad_auth", "op_claimable_missing", "op_low_reserve"] {
        let actions = recovery_decision(&[op(class)]);
        assert!(
            !actions.iter().any(|a| matches!(a, RecoveryAction::SenderReissues { .. })),
            "{class} must never be reissued"
        );
        assert!(actions.iter().any(|a| matches!(a, RecoveryAction::Escalate { .. })));
    }
    // allowlisted classes still reissue after their repair step
    let actions = recovery_decision(&[op("op_no_trust"), op("success")]);
    assert!(actions.contains(&RecoveryAction::SenderReissues { payments: 2, chunks: 1 }));
}

#[test]
fn settlement_proof_requires_successful_ledger_match() {
    use aegis_kernel::settlement::*;
    let payout = pay(SRC, Some("k"));
    let tx = |successful: bool, amount: &str| LedgerTransaction {
        hash: "abc".into(),
        successful,
        ledger: 123,
        source: SRC.into(),
        memo: "salary".into(),
        operations: vec![LedgerOperation {
            op_type: "payment".into(),
            source: Some(SRC.into()),
            destination: Some(DST.into()),
            asset: Some("native".into()),
            amount: Some(amount.into()),
        }],
    };
    assert!(matches!(verify_settlement(&payout, &tx(true, "5")), SettlementProof::Proven { .. }));
    assert!(matches!(verify_settlement(&payout, &tx(false, "5")), SettlementProof::FailedOnChain { .. }));
    assert!(matches!(verify_settlement(&payout, &tx(true, "6")), SettlementProof::NoMatchingOperation { .. }));

    // guard settles only with proof; failed tx leaves it reserved
    let mut g = DuplicateGuard::new();
    let id = g.reserve(pay(SRC, Some("k")), "op", false, Some(DEFAULT_TTL_MS), 0).reservation_id.unwrap();
    assert!(g.mark_settled_verified(&id, &tx(false, "5")).is_err());
    assert!(g.holds(&id, &payout));
    assert_eq!(g.mark_settled_verified(&id, &tx(true, "5")).unwrap(), SettleOutcome::Settled);
    assert_eq!(g.release(&id), ReleaseOutcome::Settled);
}
