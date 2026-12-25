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
    // Label contract (JS parity strings); also kills the
    // cargo-mutants label replacements in the bounded CI run.
    assert_eq!(Verdict::Go.label(), "GO");
    assert_eq!(Verdict::Risky.label(), "RISKY");
    assert_eq!(Verdict::WillFail.label(), "WILL FAIL");
}

#[test]
fn guard_hard_key_blocks_same_sender_allows_other_sender_and_new_period() {
    let mut g = DuplicateGuard::new();
    assert!(
        g.reserve(
            pay(SRC, Some("2026-12")),
            "op",
            false,
            Some(DEFAULT_TTL_MS),
            0
        )
        .reserved
    );
    // same sender + same key: hard block
    assert!(
        !g.reserve(
            pay(SRC, Some("2026-12")),
            "op2",
            false,
            Some(DEFAULT_TTL_MS),
            1
        )
        .reserved
    );
    // next period, new key: legitimate recurring payout passes
    assert!(
        g.reserve(
            pay(SRC, Some("2027-01")),
            "op",
            false,
            Some(DEFAULT_TTL_MS),
            2
        )
        .reserved
    );
    // same key, different sender: different payment
    assert!(
        g.reserve(
            pay("GOTHER", Some("2026-12")),
            "op",
            false,
            Some(DEFAULT_TTL_MS),
            3
        )
        .reserved
    );
}

#[test]
fn guard_similarity_without_key_warns_never_hard_blocks() {
    let mut g = DuplicateGuard::new();
    assert!(
        g.reserve(pay(SRC, None), "op", false, Some(DEFAULT_TTL_MS), 0)
            .reserved
    );
    let second = g.reserve(pay(SRC, None), "op", false, Some(DEFAULT_TTL_MS), 1);
    assert!(!second.reserved);
    assert!(matches!(
        second.check,
        Check::NeedsConfirmation { similar: 1, .. }
    ));
    // explicit operator confirmation lets the recurring payout through
    assert!(
        g.reserve(pay(SRC, None), "op", true, Some(DEFAULT_TTL_MS), 2)
            .reserved
    );
}

#[test]
fn guard_settled_never_released_never_expires() {
    let mut g = DuplicateGuard::new();
    let r = g.reserve(pay(SRC, Some("k")), "op", false, Some(1000), 0);
    let id = r.reservation_id.unwrap();
    assert_eq!(
        g.mark_settled_unverified_test_only(&id, "abc"),
        SettleOutcome::Settled
    );
    assert_eq!(g.release(&id), ReleaseOutcome::Settled);
    // far past TTL: settled still blocks
    assert!(matches!(
        g.check(&pay(SRC, Some("k")), 10_000_000),
        Check::Blocked { .. }
    ));
    assert_eq!(
        g.mark_settled_unverified_test_only(&id, "abc"),
        SettleOutcome::AlreadySettled
    );
    assert_eq!(g.release("nope"), ReleaseOutcome::Unknown);
}

#[test]
fn guard_reservation_lease_expires() {
    let mut g = DuplicateGuard::new();
    assert!(
        g.reserve(pay(SRC, Some("k")), "op", false, Some(1000), 0)
            .reserved
    );
    assert!(matches!(
        g.check(&pay(SRC, Some("k")), 500),
        Check::Blocked { .. }
    ));
    // after TTL the lease no longer blocks
    assert!(
        g.reserve(pay(SRC, Some("k")), "op", false, Some(1000), 2000)
            .reserved
    );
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

    let ok = verify_before_signing(
        &plan_with(pay(SRC, Some("k")), 100, true),
        &g,
        std::slice::from_ref(&id),
        &seqs,
        true,
        1,
    );
    assert!(ok.ok && ok.bound);
    assert_eq!(ok.label, "READY FOR HUMAN SIGNING");

    // unreserved plan never passes
    let un = verify_before_signing(
        &plan_with(pay(SRC, Some("k")), 100, true),
        &g,
        &[],
        &seqs,
        true,
        1,
    );
    assert!(!un.ok && !un.bound);

    // stale sequence fails
    let stale = verify_before_signing(
        &plan_with(pay(SRC, Some("k")), 99, true),
        &g,
        std::slice::from_ref(&id),
        &seqs,
        true,
        1,
    );
    assert!(!stale.ok && stale.stale_steps == vec![1]);

    // step without XDR fails and is DRAFT
    let draft = verify_before_signing(
        &plan_with(pay(SRC, Some("k")), 100, false),
        &g,
        std::slice::from_ref(&id),
        &seqs,
        true,
        1,
    );
    assert!(!draft.ok);
    assert_eq!(draft.label, "DRAFT — DO NOT SIGN");

    // failed gate releases reservations so a rebuilt plan can reserve again
    assert_eq!(g.release_plan(&[id]), 1);
    assert!(
        g.reserve(pay(SRC, Some("k")), "op", false, Some(DEFAULT_TTL_MS), 1)
            .reserved
    );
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
    assert!(actions.contains(&RecoveryAction::SenderReissues {
        payments: 1,
        chunks: 1
    }));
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
    let v = verify_before_signing(&plan, &g, std::slice::from_ref(&id), &seqs, true, 1);
    assert!(!v.ok);
    assert_eq!(v.label, "DRAFT — DO NOT SIGN");
    assert_eq!(v.unverified_steps, vec![1]);
    assert_eq!(v.stale_steps, vec![1]);
    assert!(v.reasons.iter().any(|r| r.contains("UNVERIFIED")));
    // signer sequence not fetched at all: also unverified, fail-closed
    let v2 = verify_before_signing(
        &plan_with(pay(SRC, Some("k")), 100, true),
        &g,
        &[id],
        &HashMap::new(),
        true,
        1,
    );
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
    for class in [
        "unknown",
        "op_contract_trapped",
        "op_bad_auth",
        "op_claimable_missing",
        "op_low_reserve",
    ] {
        let actions = recovery_decision(&[op(class)]);
        assert!(
            !actions
                .iter()
                .any(|a| matches!(a, RecoveryAction::SenderReissues { .. })),
            "{class} must never be reissued"
        );
        assert!(actions
            .iter()
            .any(|a| matches!(a, RecoveryAction::Escalate { .. })));
    }
    // allowlisted classes still reissue after their repair step
    let actions = recovery_decision(&[op("op_no_trust"), op("success")]);
    assert!(actions.contains(&RecoveryAction::SenderReissues {
        payments: 2,
        chunks: 1
    }));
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
    assert!(matches!(
        verify_settlement(&payout, &tx(true, "5")),
        SettlementProof::Proven { .. }
    ));
    assert!(matches!(
        verify_settlement(&payout, &tx(false, "5")),
        SettlementProof::FailedOnChain { .. }
    ));
    assert!(matches!(
        verify_settlement(&payout, &tx(true, "6")),
        SettlementProof::NoMatchingOperation { .. }
    ));

    // guard settles only with proof; failed tx leaves it reserved
    let mut g = DuplicateGuard::new();
    let id = g
        .reserve(pay(SRC, Some("k")), "op", false, Some(DEFAULT_TTL_MS), 0)
        .reservation_id
        .unwrap();
    assert!(g.mark_settled_verified(&id, &tx(false, "5")).is_err());
    assert!(g.holds(&id, &payout));
    assert_eq!(
        g.mark_settled_verified(&id, &tx(true, "5")).unwrap(),
        SettleOutcome::Settled
    );
    assert_eq!(g.release(&id), ReleaseOutcome::Settled);
}

#[test]
fn gate_block_matrix_all_sequence_conditions() {
    // Critical Fix 1 (Zul 24 Dec 2026): every missing-sequence condition
    // BLOCKS; only complete fresh metadata passes.
    let mut g = DuplicateGuard::new();
    let id = g
        .reserve(pay(SRC, Some("k")), "op", false, Some(DEFAULT_TTL_MS), 0)
        .reservation_id
        .unwrap();
    let seqs: HashMap<String, i64> = [(SRC.into(), 100)].into_iter().collect();

    // XDR present, sequence_used empty -> BLOCK
    let mut p = plan_with(pay(SRC, Some("k")), 100, true);
    p.steps[0].sequence_used = None;
    let v = verify_before_signing(&p, &g, std::slice::from_ref(&id), &seqs, true, 1);
    assert!(!v.ok && v.unverified_steps == vec![1] && v.label == "DRAFT — DO NOT SIGN");

    // signer sequence unavailable (empty map) -> BLOCK
    let v = verify_before_signing(
        &plan_with(pay(SRC, Some("k")), 100, true),
        &g,
        std::slice::from_ref(&id),
        &HashMap::new(),
        true,
        1,
    );
    assert!(!v.ok && v.unverified_steps == vec![1]);

    // both missing -> BLOCK
    let v = verify_before_signing(&p, &g, std::slice::from_ref(&id), &HashMap::new(), true, 1);
    assert!(!v.ok && v.unverified_steps == vec![1]);

    // multi-step: second step missing metadata blocks whole plan
    let mut p2 = plan_with(pay(SRC, Some("k")), 100, true);
    let mut s2 = p2.steps[0].clone();
    s2.step = 2;
    s2.sequence_used = None;
    s2.payouts = vec![];
    p2.steps.push(s2);
    let v = verify_before_signing(&p2, &g, std::slice::from_ref(&id), &seqs, true, 1);
    assert!(!v.ok && v.unverified_steps == vec![2]);

    // multi-signer: second signer sequence not fetched -> BLOCK
    let mut p3 = plan_with(pay(SRC, Some("k")), 100, true);
    let mut s3 = p3.steps[0].clone();
    s3.step = 2;
    s3.signer = DST.into();
    s3.sequence_used = Some(7);
    s3.payouts = vec![];
    p3.steps.push(s3);
    let v = verify_before_signing(&p3, &g, std::slice::from_ref(&id), &seqs, true, 1);
    assert!(!v.ok && v.unverified_steps == vec![2]);

    // stale (metadata present, wrong value) -> BLOCK, not unverified
    let v = verify_before_signing(
        &plan_with(pay(SRC, Some("k")), 101, true),
        &g,
        std::slice::from_ref(&id),
        &seqs,
        true,
        1,
    );
    assert!(!v.ok && v.stale_steps == vec![1] && v.unverified_steps.is_empty());

    // complete fresh metadata -> passes (control)
    let v = verify_before_signing(
        &plan_with(pay(SRC, Some("k")), 100, true),
        &g,
        &[id],
        &seqs,
        true,
        1,
    );
    assert!(v.ok && v.label == "READY FOR HUMAN SIGNING");
}

#[test]
fn reissue_every_class_matrix() {
    // Critical Fix 2 (Zul 24 Dec 2026): only eligible classes reissue;
    // unknown / bad-auth / ambiguous / no-repair classes ESCALATE.
    let op = |class: &str| FailedOp {
        class: class.into(),
        op_type: "payment".into(),
        destination: Some(DST.into()),
        asset: Some("XLM".into()),
        amount: Some("1".into()),
    };
    let reissues = |a: &[RecoveryAction]| {
        a.iter()
            .filter_map(|x| match x {
                RecoveryAction::SenderReissues { payments, .. } => Some(*payments),
                _ => None,
            })
            .sum::<usize>()
    };
    let escalates = |a: &[RecoveryAction], class: &str| {
        a.iter()
            .any(|x| matches!(x, RecoveryAction::Escalate { class: c, .. } if c == class))
    };

    // eligible: reissue exactly 1, no escalate
    for class in ["success", "op_no_trust", "op_line_full", "op_underfunded"] {
        let a = recovery_decision(&[op(class)]);
        assert_eq!(reissues(&a), 1, "{class} must reissue");
        assert!(!escalates(&a, class), "{class} must not escalate");
        assert!(REISSUE_ALLOWLIST.contains(&class));
    }
    // ineligible: never reissue, always escalate
    for class in [
        "unknown",
        "op_bad_auth",
        "op_no_account",
        "op_not_authorized",
        "op_src_no_trust",
        "op_under_destmin",
        "op_over_sendmax",
        "op_too_few_offers",
        "op_low_reserve",
        "op_already_exist",
        "op_invalid_limit",
        "op_no_issuer",
        "op_offer_not_found",
        "op_cross_self",
        "op_claimable_missing",
        "op_contract_trapped",
        "ambiguous",
        "unconfirmed",
        "",
    ] {
        let a = recovery_decision(&[op(class)]);
        assert_eq!(reissues(&a), 0, "{class} must never reissue");
        assert!(escalates(&a, class), "{class} must escalate");
        assert!(!REISSUE_ALLOWLIST.contains(&class));
    }
    // op_no_destination parks claimable, never reissues, never escalates
    let a = recovery_decision(&[op("op_no_destination")]);
    assert_eq!(reissues(&a), 0);
    assert!(a
        .iter()
        .any(|x| matches!(x, RecoveryAction::SenderParksClaimable { .. })));
    // mixed batch: only eligible counted
    let a = recovery_decision(&[
        op("success"),
        op("op_no_trust"),
        op("unknown"),
        op("op_bad_auth"),
        op("op_no_destination"),
    ]);
    assert_eq!(reissues(&a), 2);
    assert!(escalates(&a, "unknown") && escalates(&a, "op_bad_auth"));
    // non-payment op types never reissue even if class allowlisted
    let mut o = op("op_no_trust");
    o.op_type = "manage_sell_offer".into();
    assert_eq!(reissues(&recovery_decision(&[o])), 0);
}

#[test]
fn evidence_receipt_binds_hash_and_operation_plan_alone_not_proven() {
    use aegis_kernel::settlement::*;
    let payout = pay(SRC, Some("k"));
    let tx = LedgerTransaction {
        hash: "deadbeef".into(),
        successful: true,
        ledger: 999,
        source: SRC.into(),
        memo: "salary".into(),
        operations: vec![
            LedgerOperation {
                op_type: "payment".into(),
                source: Some(SRC.into()),
                destination: Some(DST.into()),
                asset: Some("native".into()),
                amount: Some("6".into()),
            },
            LedgerOperation {
                op_type: "payment".into(),
                source: Some(SRC.into()),
                destination: Some(DST.into()),
                asset: Some("native".into()),
                amount: Some("5".into()),
            },
        ],
    };
    // binds exact operation index 1, not just the hash
    assert_eq!(
        verify_settlement(&payout, &tx),
        SettlementProof::Proven {
            hash: "deadbeef".into(),
            ledger: 999,
            operation_index: 1
        }
    );
    // plan alone / no entries: not proven
    assert_eq!(recovery_outcome(&[], 0), RecoveryOutcome::PlannedNotProven);
    let proven = evidence_entry(&payout, &tx);
    assert_eq!(
        recovery_outcome(std::slice::from_ref(&proven), 1),
        RecoveryOutcome::Proven { proven: 1 }
    );
    let mut failed_tx = tx.clone();
    failed_tx.successful = false;
    let unproven = evidence_entry(&payout, &failed_tx);
    assert_eq!(
        recovery_outcome(std::slice::from_ref(&unproven), 1),
        RecoveryOutcome::PlannedNotProven
    );
    assert_eq!(
        recovery_outcome(&[proven.clone(), unproven], 2),
        RecoveryOutcome::PartiallyProven {
            proven: 1,
            total: 2
        }
    );
}

#[test]
fn adversarial_concurrent_stale_ambiguous_duplicate() {
    // Critical Fix 5 (Zul 24 Dec 2026), operator-run adversarial suite.
    use std::sync::{Arc, Mutex};
    // concurrent payment: 16 threads, one key, exactly one reservation
    let guard = Arc::new(Mutex::new(DuplicateGuard::new()));
    let handles: Vec<_> = (0..16)
        .map(|i| {
            let g = Arc::clone(&guard);
            std::thread::spawn(move || {
                g.lock()
                    .unwrap()
                    .reserve(
                        pay(SRC, Some("adv")),
                        &format!("op-{i}"),
                        false,
                        Some(DEFAULT_TTL_MS),
                        0,
                    )
                    .reserved
            })
        })
        .collect();
    assert_eq!(
        handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .filter(|r| *r)
            .count(),
        1
    );
    // stale XDR: sequence moved on -> BLOCK
    let mut g = DuplicateGuard::new();
    let id = g
        .reserve(pay(SRC, Some("k")), "op", false, Some(DEFAULT_TTL_MS), 0)
        .reservation_id
        .unwrap();
    let seqs: HashMap<String, i64> = [(SRC.into(), 105)].into_iter().collect();
    assert!(
        !verify_before_signing(
            &plan_with(pay(SRC, Some("k")), 100, true),
            &g,
            std::slice::from_ref(&id),
            &seqs,
            true,
            1
        )
        .ok
    );
    // ambiguous transaction: unknown class escalates, never reissues
    let a = recovery_decision(&[FailedOp {
        class: "unknown".into(),
        op_type: "payment".into(),
        destination: Some(DST.into()),
        asset: Some("XLM".into()),
        amount: Some("1".into()),
    }]);
    assert!(a
        .iter()
        .all(|x| !matches!(x, RecoveryAction::SenderReissues { .. })));
    // duplicate settlement: settled replay blocked, release refused
    assert_eq!(
        g.mark_settled_unverified_test_only(&id, "h1"),
        SettleOutcome::Settled
    );
    // conflicting hash on a settled record is rejected, not masked
    // as idempotent AlreadySettled (same-hash replay stays idempotent)
    assert_eq!(
        g.mark_settled_unverified_test_only(&id, "h2"),
        SettleOutcome::Rejected
    );
    assert_eq!(
        g.mark_settled_unverified_test_only(&id, "h1"),
        SettleOutcome::AlreadySettled
    );
    assert_eq!(g.release(&id), ReleaseOutcome::Settled);
    assert!(
        !g.reserve(pay(SRC, Some("k")), "op2", false, Some(DEFAULT_TTL_MS), 1)
            .reserved
    );
}

#[test]
fn acceptance_incomplete_metadata_and_duplicate_evidence_fail_closed() {
    // Allowlisted class without verified payment metadata: escalate, no reissue.
    for class in ["success", "op_no_trust", "op_line_full", "op_underfunded"] {
        let a = recovery_decision(&[FailedOp {
            class: class.into(),
            op_type: "payment".into(),
            destination: None,
            asset: Some("XLM".into()),
            amount: Some("1".into()),
        }]);
        assert!(
            !a.iter()
                .any(|x| matches!(x, RecoveryAction::SenderReissues { .. })),
            "{class}"
        );
        assert!(
            a.iter()
                .any(|x| matches!(x, RecoveryAction::Escalate { .. })),
            "{class}"
        );
    }
    // Negative sequence metadata is inconsistent, never READY.
    let mut g = DuplicateGuard::new();
    let id = g
        .reserve(pay(SRC, Some("neg")), "op", false, Some(DEFAULT_TTL_MS), 0)
        .reservation_id
        .unwrap();
    let seqs: HashMap<String, i64> = [(SRC.into(), -1)].into_iter().collect();
    let v = verify_before_signing(
        &plan_with(pay(SRC, Some("neg")), -1, true),
        &g,
        &[id],
        &seqs,
        true,
        1,
    );
    assert!(!v.ok && v.unverified_steps == vec![1]);
    // Same operation cited twice / omitted payout cannot prove recovery.
    use aegis_kernel::settlement::*;
    let entry = EvidenceEntry {
        destination: DST.into(),
        asset: "XLM".into(),
        amount: "5".into(),
        proof: SettlementProof::Proven {
            hash: "h".into(),
            ledger: 1,
            operation_index: 0,
        },
    };
    assert_eq!(
        recovery_outcome(&[entry.clone(), entry.clone()], 2),
        RecoveryOutcome::PartiallyProven {
            proven: 1,
            total: 2
        }
    );
    assert_eq!(
        recovery_outcome(&[entry], 2),
        RecoveryOutcome::PartiallyProven {
            proven: 1,
            total: 2
        }
    );
}
