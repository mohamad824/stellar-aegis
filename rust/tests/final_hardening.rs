//! Final security & production hardening tests (Zul 24 Dec 2026):
//! staged recovery repair verification, receipt integrity/replay,
//! adversarial settlement/gate cases and 1,000 deterministic
//! property cases with reproducible seeds. Operator-run evidence,
//! not independent validation.

use aegis_kernel::diagnosis::{recovery_decision, FailedOp, RecoveryAction};
use aegis_kernel::gate::{verify_before_signing, Plan, PlanStep};
use aegis_kernel::guard::{DuplicateGuard, Payout, SettleOutcome};
use aegis_kernel::receipt::{
    sha256_hex, verify_receipt, PaymentReceipt, ReceiptStatus, ReplayRegistry,
};
use aegis_kernel::recovery::{
    AccountEvidence, BalanceEvidence, PreconditionEvidence, RecoveryCase, RecoveryState,
    RepairExecutionEvidence,
};
use aegis_kernel::settlement::{
    verify_settlement, verify_settlement_at, LedgerOperation, LedgerTransaction, SettlementProof,
};
use std::collections::HashMap;

const SRC: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DST: &str = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ";
const ASSET: &str = "USDC:GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCQ";

fn payout() -> Payout {
    Payout {
        sender: SRC.into(),
        destination: DST.into(),
        asset: ASSET.into(),
        amount: "25".into(),
        memo: "salary".into(),
        idempotency_key: Some("pay-1".into()),
    }
}

fn account(id: &str, fetched_at_ms: i64, balances: Vec<BalanceEvidence>) -> AccountEvidence {
    AccountEvidence {
        account: id.into(),
        exists: Some(true),
        sequence: Some(100),
        ledger: Some(50_000),
        fetched_at_ms,
        balances,
    }
}

fn balance(asset: &str, amount: &str, limit: Option<&str>) -> BalanceEvidence {
    BalanceEvidence {
        asset: asset.into(),
        balance: amount.into(),
        limit: limit.map(str::to_string),
        authorized: Some(true),
        auth_required: Some(true),
    }
}

fn evidence(now_ms: i64) -> PreconditionEvidence {
    PreconditionEvidence {
        sender: Some(account(
            SRC,
            now_ms,
            vec![balance(ASSET, "100", Some("1000"))],
        )),
        recipient: Some(account(
            DST,
            now_ms,
            vec![balance(ASSET, "0", Some("1000"))],
        )),
        now_ms,
        max_age_ms: 60_000,
        operator_authorized: true,
        authorization_id: "auth-1".into(),
        authorized_at_ms: now_ms,
        authorization_expires_at_ms: now_ms + 60_000,
    }
}

fn ledger_tx(successful: bool, hash: &str) -> LedgerTransaction {
    LedgerTransaction {
        hash: hash.into(),
        successful,
        ledger: 50_001,
        source: SRC.into(),
        memo: "salary".into(),
        operations: vec![LedgerOperation {
            op_type: "payment".into(),
            source: None,
            destination: Some(DST.into()),
            asset: Some(ASSET.into()),
            amount: Some("25.0000000".into()),
        }],
    }
}

fn repaired_case() -> RecoveryCase {
    let mut case = RecoveryCase::new(payout(), "op_no_trust", 0);
    assert_eq!(
        case.classify_repair(1).unwrap(),
        RecoveryState::RepairRequired
    );
    assert_eq!(
        case.propose_repair(2, true, "auth-1").unwrap(),
        RecoveryState::RepairProposed
    );
    case
}

#[test]
fn recovery_plan_alone_never_eligible_and_submission_is_not_proof() {
    let mut case = repaired_case();
    // Plan proposed: preconditions cannot be verified into eligibility.
    assert!(case.verify_preconditions(&evidence(10)).is_err());
    assert_eq!(case.state, RecoveryState::RepairProposed);
    // Repair submitted by operator: still not eligible, not verified.
    let state = case
        .record_repair_executed(&RepairExecutionEvidence {
            operator_id: "operator-1".into(),
            repair_tx_hash: "repair-hash".into(),
            explicit_authorization: true,
            submitted_at_ms: 3,
        })
        .unwrap();
    assert_eq!(state, RecoveryState::RepairExecutedByOperator);
    assert!(case.propose_reissue(&evidence(10)).is_err());
    // Fresh verified evidence: REPAIR_VERIFIED -> REISSUE_ELIGIBLE.
    assert_eq!(
        case.verify_preconditions(&evidence(10)).unwrap(),
        RecoveryState::ReissueEligible
    );
    assert!(case
        .audit
        .iter()
        .any(|e| e.to == RecoveryState::RepairVerified && e.accepted));
    // Reissue proposal revalidates fresh; settlement only from ledger.
    assert_eq!(
        case.propose_reissue(&evidence(20)).unwrap(),
        RecoveryState::ReissueProposed
    );
    assert!(case.verify_settlement(21, &ledger_tx(false, "h")).is_err());
    assert_eq!(case.state, RecoveryState::ReissueProposed);
    assert_eq!(
        case.verify_settlement(22, &ledger_tx(true, "settle-hash"))
            .unwrap(),
        RecoveryState::SettlementVerified
    );
    assert!(case.audit.iter().all(|e| !e.evidence_digest.is_empty()));
}

#[test]
fn recovery_unverified_trustline_balance_unknown_stale_all_fail_closed() {
    let executed = |case: &mut RecoveryCase| {
        case.record_repair_executed(&RepairExecutionEvidence {
            operator_id: "op".into(),
            repair_tx_hash: "repair".into(),
            explicit_authorization: true,
            submitted_at_ms: 3,
        })
        .unwrap();
    };
    // Trustline still missing after claimed repair.
    let mut case = repaired_case();
    executed(&mut case);
    let mut ev = evidence(10);
    ev.recipient = Some(account(DST, 10, vec![balance("XLM", "10", None)]));
    assert!(case.verify_preconditions(&ev).is_err());
    assert_eq!(case.state, RecoveryState::RepairExecutedByOperator);
    // Trustline limit headroom insufficient (held 990 + 25 > 1000).
    let mut case = repaired_case();
    executed(&mut case);
    let mut ev = evidence(10);
    ev.recipient = Some(account(DST, 10, vec![balance(ASSET, "990", Some("1000"))]));
    assert!(case.verify_preconditions(&ev).is_err());
    // Unauthorized trustline for auth-required asset.
    let mut case = repaired_case();
    executed(&mut case);
    let mut ev = evidence(10);
    let mut b = balance(ASSET, "0", Some("1000"));
    b.authorized = Some(false);
    ev.recipient = Some(account(DST, 10, vec![b]));
    assert!(case.verify_preconditions(&ev).is_err());
    // Authorization state unknown.
    let mut case = repaired_case();
    executed(&mut case);
    let mut ev = evidence(10);
    let mut b = balance(ASSET, "0", Some("1000"));
    b.auth_required = None;
    ev.recipient = Some(account(DST, 10, vec![b]));
    assert!(case.verify_preconditions(&ev).is_err());
    // Sender balance insufficient after top-up.
    let mut case = RecoveryCase::new(payout(), "op_underfunded", 0);
    case.classify_repair(1).unwrap();
    case.propose_repair(2, true, "auth-1").unwrap();
    executed(&mut case);
    let mut ev = evidence(10);
    ev.sender = Some(account(SRC, 10, vec![balance(ASSET, "10", Some("1000"))]));
    assert!(case.verify_preconditions(&ev).is_err());
    // Unknown account state (Horizon timeout): exists=None.
    let mut case = repaired_case();
    executed(&mut case);
    let mut ev = evidence(10);
    let mut recipient = account(DST, 10, vec![balance(ASSET, "0", Some("1000"))]);
    recipient.exists = None;
    ev.recipient = Some(recipient);
    assert!(case.verify_preconditions(&ev).is_err());
    // Stale account evidence.
    let mut case = repaired_case();
    executed(&mut case);
    let mut ev = evidence(1_000_000);
    ev.recipient = Some(account(DST, 10, vec![balance(ASSET, "0", Some("1000"))]));
    assert!(case.verify_preconditions(&ev).is_err());
    // No explicit operator authorization.
    let mut case = repaired_case();
    executed(&mut case);
    let mut ev = evidence(10);
    ev.operator_authorized = false;
    assert!(case.verify_preconditions(&ev).is_err());
    // Repair execution without authorization/hash refused.
    let mut case = repaired_case();
    assert!(case
        .record_repair_executed(&RepairExecutionEvidence {
            operator_id: "op".into(),
            repair_tx_hash: String::new(),
            explicit_authorization: false,
            submitted_at_ms: 3,
        })
        .is_err());
    assert_eq!(case.state, RecoveryState::RepairProposed);
}

#[test]
fn recovery_unknown_bad_auth_ambiguous_escalate_never_reissue() {
    for class in [
        "unknown",
        "op_bad_auth",
        "ambiguous",
        "op_not_authorized",
        "op_no_destination",
    ] {
        let mut case = RecoveryCase::new(payout(), class, 0);
        assert_eq!(
            case.classify_repair(1).unwrap(),
            RecoveryState::Escalated,
            "{class}"
        );
        assert!(case.propose_reissue(&evidence(10)).is_err());
    }
    // Healthy rolled-back payment: no repair, still needs fresh evidence.
    let mut case = RecoveryCase::new(payout(), "success", 0);
    assert_eq!(
        case.classify_repair(1).unwrap(),
        RecoveryState::RepairVerified
    );
    assert_eq!(
        case.verify_preconditions(&evidence(10)).unwrap(),
        RecoveryState::ReissueEligible
    );
    // Stale evidence at reissue proposal time blocks even when eligible.
    let mut stale = evidence(1_000_000);
    stale.sender = Some(account(SRC, 10, vec![balance(ASSET, "100", Some("1000"))]));
    assert!(case.propose_reissue(&stale).is_err());
    assert_eq!(case.state, RecoveryState::ReissueEligible);
}

fn receipt(status: ReceiptStatus) -> PaymentReceipt {
    let mut r = PaymentReceipt {
        payment_id: "pay-1".into(),
        sender: SRC.into(),
        destination: DST.into(),
        asset: ASSET.into(),
        amount: "25".into(),
        memo: "salary".into(),
        idempotency_key: Some("pay-1".into()),
        preflight_verdict: "GO".into(),
        final_gate_result: "READY FOR HUMAN SIGNING".into(),
        status,
        transaction_hash: Some("settle-hash".into()),
        operation_index: Some(0),
        ledger: Some(50_001),
        ledger_verification_result: "proven".into(),
        recovery_actions: vec!["recipient_adds_trustline".into()],
        reconciliation_result: "matched".into(),
        issued_at_ms: 1_000,
        evidence_fetched_at_ms: 900,
        evidence_freshness_ms: 60_000,
        integrity_digest: String::new(),
    };
    r.seal();
    r
}

#[test]
fn receipt_sha256_known_vectors_and_integrity_replay_tamper() {
    // FIPS 180-4 known vectors.
    assert_eq!(
        sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    let verified = receipt(ReceiptStatus::Verified);
    assert!(verify_receipt(&verified, Some(&verified.integrity_digest.clone())).is_ok());
    // Cross-language vector: identical fixture in JS
    // (test/final-hardening.test.mjs) seals to this exact digest.
    assert_eq!(
        verified.integrity_digest,
        "36dc9801d82d937a6b12eaa985e41613a589c8b5ab1c3e3afd5b2dbb140567f2"
    );
    // Tamper any bound field -> digest mismatch.
    let mut tampered = verified.clone();
    tampered.amount = "26".into();
    assert!(verify_receipt(&tampered, None).is_err());
    let mut tampered = verified.clone();
    tampered.recovery_actions.push("forged".into());
    assert!(verify_receipt(&tampered, None).is_err());
    // Proposed must never claim proven settlement.
    let proposed = receipt(ReceiptStatus::Proposed);
    assert!(verify_receipt(&proposed, None).is_err());
    // Verified without operation binding rejected even when sealed.
    let mut unbound = receipt(ReceiptStatus::Verified);
    unbound.operation_index = None;
    unbound.seal();
    assert!(verify_receipt(&unbound, None).is_err());
    // Replay + conflict + duplicate operation evidence.
    let mut registry = ReplayRegistry::new();
    registry.register(&verified).unwrap();
    assert!(
        registry.register(&verified).is_err(),
        "exact replay rejected"
    );
    let mut conflict = receipt(ReceiptStatus::Verified);
    conflict.amount = "30".into();
    conflict.seal();
    assert!(
        registry.register(&conflict).is_err(),
        "same payment id conflict"
    );
    let mut duplicate_op = receipt(ReceiptStatus::Verified);
    duplicate_op.payment_id = "pay-2".into();
    duplicate_op.idempotency_key = Some("pay-2".into());
    duplicate_op.seal();
    assert!(
        registry.register(&duplicate_op).is_err(),
        "one op, two payments"
    );
}

#[test]
fn settlement_adversarial_forged_wrong_ambiguous_duplicate() {
    let p = payout();
    // Forged/wrong everything.
    for mutate in [
        |tx: &mut LedgerTransaction| tx.successful = false,
        |tx: &mut LedgerTransaction| tx.operations[0].destination = Some(SRC.into()),
        |tx: &mut LedgerTransaction| tx.operations[0].asset = Some("XLM".into()),
        |tx: &mut LedgerTransaction| tx.operations[0].amount = Some("26".into()),
        |tx: &mut LedgerTransaction| tx.operations[0].source = Some(DST.into()),
        |tx: &mut LedgerTransaction| tx.memo = "other".into(),
        |tx: &mut LedgerTransaction| tx.operations.clear(),
    ] {
        let mut tx = ledger_tx(true, "h");
        mutate(&mut tx);
        assert!(
            !matches!(verify_settlement(&p, &tx), SettlementProof::Proven { .. }),
            "{tx:?}"
        );
    }
    // Ambiguous identical operations: unbound index proves nothing,
    // bound index proves exactly that operation.
    let mut tx = ledger_tx(true, "h");
    tx.operations.push(tx.operations[0].clone());
    assert!(matches!(
        verify_settlement(&p, &tx),
        SettlementProof::Ambiguous { matches: 2, .. }
    ));
    assert!(matches!(
        verify_settlement_at(&p, &tx, 1),
        SettlementProof::Proven {
            operation_index: 1,
            ..
        }
    ));
    assert!(matches!(
        verify_settlement_at(&p, &tx, 5),
        SettlementProof::NoMatchingOperation { .. }
    ));
    // Duplicate settlement idempotent with same proof, conflict rejected.
    let mut guard = DuplicateGuard::new();
    let id = guard
        .reserve(p.clone(), "op", false, None, 0)
        .reservation_id
        .unwrap();
    assert_eq!(
        guard
            .mark_settled_verified(&id, &ledger_tx(true, "h1"))
            .unwrap(),
        SettleOutcome::Settled
    );
    assert_eq!(
        guard
            .mark_settled_verified(&id, &ledger_tx(true, "h1"))
            .unwrap(),
        SettleOutcome::AlreadySettled
    );
    assert!(guard
        .mark_settled_verified(&id, &ledger_tx(true, "h2"))
        .is_err());
}

#[test]
fn gate_adversarial_incorrect_signer_expired_evidence_mismatched_payout() {
    let p = payout();
    let mut guard = DuplicateGuard::new();
    let id = guard
        .reserve(p.clone(), "op", false, None, 0)
        .reservation_id
        .unwrap();
    let plan = |signer: &str, sequence: Option<i64>, payouts: Vec<Payout>| Plan {
        steps: vec![PlanStep {
            step: 1,
            action: "sender_reissues".into(),
            signer: signer.into(),
            has_xdr: true,
            blocked: None,
            sequence_used: sequence,
            payouts,
        }],
    };
    let sequences: HashMap<String, i64> = [(SRC.into(), 100)].into_iter().collect();
    // Correct binding passes.
    assert!(
        verify_before_signing(
            &plan(SRC, Some(100), vec![p.clone()]),
            &guard,
            std::slice::from_ref(&id),
            &sequences,
            true,
            1
        )
        .ok
    );
    // Incorrect signer (sequence evidence for another account).
    assert!(
        !verify_before_signing(
            &plan(DST, Some(100), vec![p.clone()]),
            &guard,
            std::slice::from_ref(&id),
            &sequences,
            true,
            1
        )
        .ok
    );
    // Stale sequence.
    assert!(
        !verify_before_signing(
            &plan(SRC, Some(99), vec![p.clone()]),
            &guard,
            std::slice::from_ref(&id),
            &sequences,
            true,
            1
        )
        .ok
    );
    // Missing reservation.
    assert!(
        !verify_before_signing(
            &plan(SRC, Some(100), vec![p.clone()]),
            &guard,
            &[],
            &sequences,
            true,
            1
        )
        .ok
    );
    // Mismatched payout bound to the reservation.
    let mut other = p.clone();
    other.amount = "26".into();
    assert!(
        !verify_before_signing(
            &plan(SRC, Some(100), vec![other]),
            &guard,
            &[id],
            &sequences,
            true,
            1
        )
        .ok
    );
    // Simulation unsafe (expired preflight evidence surfaces here).
    let id2 = {
        let mut g = DuplicateGuard::new();
        let reserved = g
            .reserve(p.clone(), "op", false, None, 0)
            .reservation_id
            .unwrap();
        assert!(
            !verify_before_signing(
                &plan(SRC, Some(100), vec![p]),
                &g,
                std::slice::from_ref(&reserved),
                &sequences,
                false,
                1
            )
            .ok
        );
        reserved
    };
    assert!(!id2.is_empty());
}

/// Deterministic LCG; failure output carries the seed/case for replay.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        self.0 >> 11
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

#[test]
fn property_1000_deterministic_cases_fail_closed_invariants() {
    let classes = [
        "success",
        "op_no_trust",
        "op_line_full",
        "op_underfunded",
        "op_no_destination",
        "op_bad_auth",
        "unknown",
        "ambiguous",
        "op_not_authorized",
        "op_src_no_trust",
    ];
    let mut rng = Rng(0x000a_e615_2026_1224);
    for case_no in 0..1000u64 {
        let class = classes[rng.below(classes.len() as u64) as usize];
        let amount = 1 + rng.below(10_000);
        let op = FailedOp {
            class: class.into(),
            op_type: "payment".into(),
            destination: Some(DST.into()),
            asset: Some(ASSET.into()),
            amount: Some(amount.to_string()),
        };
        let actions = recovery_decision(std::slice::from_ref(&op));
        let reissued: usize = actions
            .iter()
            .map(|a| match a {
                RecoveryAction::SenderReissues { payments, .. } => *payments,
                _ => 0,
            })
            .sum();
        if !aegis_kernel::diagnosis::REISSUE_ALLOWLIST.contains(&class) {
            assert_eq!(
                reissued, 0,
                "seed case {case_no}: {class} must never reissue"
            );
        }
        // Recovery state machine: non-allowlist always escalates;
        // allowlist never reaches eligibility without verified evidence.
        let mut recovery = RecoveryCase::new(payout(), class, 0);
        let state = recovery.classify_repair(1).unwrap();
        if !aegis_kernel::diagnosis::REISSUE_ALLOWLIST.contains(&class) {
            assert_eq!(state, RecoveryState::Escalated, "seed case {case_no}");
        } else {
            assert_ne!(state, RecoveryState::ReissueEligible, "seed case {case_no}");
        }
        // Settlement: random amount mutation never proves the payout.
        let mut tx = ledger_tx(true, "h");
        tx.operations[0].amount = Some((amount + 1).to_string());
        assert!(
            !matches!(
                verify_settlement(&payout(), &tx),
                SettlementProof::Proven { .. }
            ),
            "seed case {case_no}"
        );
        // Receipt tamper: any amount change breaks integrity.
        let mut r = receipt(ReceiptStatus::Verified);
        r.amount = (amount + 1).to_string();
        assert!(verify_receipt(&r, None).is_err(), "seed case {case_no}");
    }
    println!("PROPERTY EXECUTED: 1000 deterministic cases, seed 0xae61520261224");
}
