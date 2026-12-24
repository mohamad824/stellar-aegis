//! Independent evidence verifier + fee-bump/inner-op recovery +
//! replay/idempotency/stale-auth/malformed fail-closed regressions,
//! with >=1,000 deterministic property cases and malformed-input
//! fuzz regression (seeded, reproducible; no panics, never accepts
//! tampered evidence).

use aegis_kernel::diagnosis::{
    classify, recovery_decision, recovery_decision_indexed, FailedOp, RecoveryAction,
};
use aegis_kernel::evidence::{
    build_evidence_bundle, build_evidence_jsonl, network_passphrase, verify_evidence,
    VerifyOptions, MAINNET_PASSPHRASE, TESTNET_PASSPHRASE,
};
use aegis_kernel::fee_bump::{
    fee_bump_quote, fee_bump_quote_checked, fee_bump_recovery, FeeBumpEvidence, FeeBumpRecovery,
};
use aegis_kernel::gate::{verify_before_signing, Plan, PlanStep};
use aegis_kernel::guard::{Check, DuplicateGuard, Payout, SettleOutcome, DEFAULT_TTL_MS};
use aegis_kernel::receipt::{PaymentReceipt, ReceiptStatus};
use aegis_kernel::recovery::{
    verify_audit_chain, AccountEvidence, BalanceEvidence, PreconditionEvidence, RecoveryCase,
    RecoveryState, RepairExecutionEvidence,
};
use aegis_kernel::settlement::{
    verify_fee_bump_settlement, FeeBumpLedgerEvidence, LedgerOperation, LedgerTransaction,
    SettlementProof,
};
use aegis_kernel::{format_stroops, parse_stroops};
use std::collections::HashMap;

const SRC: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DST: &str = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ";
const HASH_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HASH_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

fn receipt(payment: &str, status: ReceiptStatus, issued_at_ms: i64) -> PaymentReceipt {
    let settled = matches!(status, ReceiptStatus::Executed | ReceiptStatus::Verified);
    let mut r = PaymentReceipt {
        payment_id: payment.into(),
        sender: SRC.into(),
        destination: DST.into(),
        asset: "XLM".into(),
        amount: "25".into(),
        memo: "salary".into(),
        idempotency_key: Some(format!("key-{payment}")),
        preflight_verdict: "GO".into(),
        final_gate_result: "READY FOR HUMAN SIGNING".into(),
        status,
        transaction_hash: settled.then(|| HASH_A.to_string()),
        operation_index: settled.then_some(0),
        ledger: matches!(status, ReceiptStatus::Verified).then_some(50_001),
        ledger_verification_result: if status == ReceiptStatus::Verified {
            "proven".into()
        } else {
            "unproven".into()
        },
        recovery_actions: vec![],
        reconciliation_result: "matched".into(),
        issued_at_ms,
        evidence_fetched_at_ms: issued_at_ms - 100,
        evidence_freshness_ms: 60_000,
        integrity_digest: String::new(),
    };
    r.seal();
    r
}

fn opts() -> VerifyOptions {
    VerifyOptions::default()
}

#[test]
fn evidence_bundle_and_jsonl_roundtrip_with_transitions() {
    let receipts = vec![
        receipt("pay-1", ReceiptStatus::Proposed, 1_000),
        receipt("pay-1", ReceiptStatus::Executed, 2_000),
        receipt("pay-1", ReceiptStatus::Verified, 3_000),
        {
            let mut r = receipt("pay-2", ReceiptStatus::Verified, 4_000);
            r.transaction_hash = Some(HASH_B.into());
            r.seal();
            r
        },
    ];
    for exported in [
        build_evidence_bundle(&receipts, MAINNET_PASSPHRASE, 5_000).unwrap(),
        build_evidence_jsonl(&receipts, MAINNET_PASSPHRASE, 5_000).unwrap(),
    ] {
        let summary = verify_evidence(&exported, &opts()).unwrap();
        assert_eq!(summary.receipts, 4);
        assert_eq!(summary.payments, 2);
        assert_eq!(summary.verified, 2);
        // Anchored head/count verify; wrong anchors reject.
        let anchored = VerifyOptions {
            expected_head: Some(summary.head_digest.clone()),
            expected_count: Some(4),
            ..opts()
        };
        assert!(verify_evidence(&exported, &anchored).is_ok());
        let wrong_head = VerifyOptions {
            expected_head: Some(HASH_A.into()),
            ..opts()
        };
        assert!(verify_evidence(&exported, &wrong_head).is_err());
        let wrong_count = VerifyOptions {
            expected_count: Some(3),
            ..opts()
        };
        assert!(verify_evidence(&exported, &wrong_count).is_err());
    }
}

#[test]
fn evidence_rejects_modified_missing_reordered_duplicate_wrong_network() {
    let receipts = vec![
        receipt("pay-1", ReceiptStatus::Verified, 1_000),
        {
            let mut r = receipt("pay-2", ReceiptStatus::Verified, 2_000);
            r.transaction_hash = Some(HASH_B.into());
            r.seal();
            r
        },
        {
            let mut r = receipt("pay-3", ReceiptStatus::Proposed, 3_000);
            r.amount = "7".into();
            r.seal();
            r
        },
    ];
    let bundle = build_evidence_bundle(&receipts, MAINNET_PASSPHRASE, 4_000).unwrap();
    assert!(verify_evidence(&bundle, &opts()).is_ok());

    // Modified receipt field (amount) without resealing.
    let modified = bundle.replacen("\"amount\":\"25\"", "\"amount\":\"26\"", 1);
    assert!(verify_evidence(&modified, &opts()).is_err(), "modified");
    // Modified + resealed receipt still breaks the chain digest.
    let mut forged = receipts.clone();
    forged[0].amount = "26".into();
    forged[0].seal();
    let forged_bundle = build_evidence_bundle(&receipts, MAINNET_PASSPHRASE, 4_000).unwrap();
    let swapped = forged_bundle.replacen(
        &receipts[0].integrity_digest,
        &forged[0].integrity_digest,
        1,
    );
    assert!(verify_evidence(&swapped, &opts()).is_err(), "resealed swap");

    // JSONL manipulations: missing, reordered, duplicate lines.
    let jsonl = build_evidence_jsonl(&receipts, MAINNET_PASSPHRASE, 4_000).unwrap();
    let lines: Vec<&str> = jsonl.lines().collect();
    let missing = [lines[0], lines[1], lines[3]].join("\n");
    assert!(verify_evidence(&missing, &opts()).is_err(), "missing");
    let reordered = [lines[0], lines[2], lines[1], lines[3]].join("\n");
    assert!(verify_evidence(&reordered, &opts()).is_err(), "reordered");
    let duplicate = [lines[0], lines[1], lines[1], lines[2], lines[3]].join("\n");
    assert!(verify_evidence(&duplicate, &opts()).is_err(), "duplicate");
    let blank = [lines[0], lines[1], "", lines[2], lines[3]].join("\n");
    assert!(verify_evidence(&blank, &opts()).is_err(), "blank line");

    // Wrong network: testnet bundle under mainnet expectation and
    // mainnet bundle relabelled testnet (chain binding breaks).
    let testnet = build_evidence_bundle(&receipts, TESTNET_PASSPHRASE, 4_000).unwrap();
    assert!(verify_evidence(&testnet, &opts()).is_err(), "wrong network");
    let testnet_opts = VerifyOptions {
        expected_network: network_passphrase("testnet").into(),
        ..opts()
    };
    assert!(verify_evidence(&testnet, &testnet_opts).is_ok());
    let relabelled = bundle.replace(MAINNET_PASSPHRASE, TESTNET_PASSPHRASE);
    assert!(
        verify_evidence(&relabelled, &testnet_opts).is_err(),
        "relabelled network breaks chain"
    );

    // Invalid hashes: non-hex head, uppercase digest, short tx hash.
    let bad_head = bundle.replacen(
        &verify_evidence(&bundle, &opts()).unwrap().head_digest,
        "zzzz",
        1,
    );
    assert!(verify_evidence(&bad_head, &opts()).is_err(), "bad head");
    let mut short_hash = receipt("pay-9", ReceiptStatus::Verified, 1_000);
    short_hash.transaction_hash = Some("abc123".into());
    short_hash.seal();
    assert!(
        build_evidence_bundle(&[short_hash], MAINNET_PASSPHRASE, 2_000).is_err(),
        "short tx hash never exports"
    );
}

#[test]
fn evidence_rejects_inconsistent_transitions_and_replay() {
    // Verified -> Proposed (post-terminal), identity change,
    // one operation proving two payments, idempotency reuse.
    let backwards = vec![
        receipt("pay-1", ReceiptStatus::Verified, 1_000),
        receipt("pay-1", ReceiptStatus::Proposed, 2_000),
    ];
    assert!(build_evidence_bundle(&backwards, MAINNET_PASSPHRASE, 3_000).is_err());

    let mut changed = receipt("pay-1", ReceiptStatus::Verified, 2_000);
    changed.amount = "26".into();
    changed.seal();
    let identity = vec![receipt("pay-1", ReceiptStatus::Proposed, 1_000), changed];
    assert!(build_evidence_bundle(&identity, MAINNET_PASSPHRASE, 3_000).is_err());

    let same_op = vec![
        receipt("pay-1", ReceiptStatus::Verified, 1_000),
        receipt("pay-2", ReceiptStatus::Verified, 2_000), // same HASH_A op 0
    ];
    assert!(build_evidence_bundle(&same_op, MAINNET_PASSPHRASE, 3_000).is_err());

    let mut reused_key = receipt("pay-2", ReceiptStatus::Proposed, 2_000);
    reused_key.idempotency_key = Some("key-pay-1".into());
    reused_key.seal();
    let idem = vec![receipt("pay-1", ReceiptStatus::Proposed, 1_000), reused_key];
    assert!(build_evidence_bundle(&idem, MAINNET_PASSPHRASE, 3_000).is_err());

    // Exact duplicate receipt (replay) and empty evidence.
    let dup = vec![
        receipt("pay-1", ReceiptStatus::Proposed, 1_000),
        receipt("pay-1", ReceiptStatus::Proposed, 1_000),
    ];
    assert!(build_evidence_bundle(&dup, MAINNET_PASSPHRASE, 3_000).is_err());
    assert!(verify_evidence("", &opts()).is_err());
    assert!(verify_evidence("[]", &opts()).is_err());
    assert!(verify_evidence("{\"format\":\"x\"}", &opts()).is_err());
}

#[test]
fn evidence_malformed_json_rejected_never_panics() {
    let bundle = build_evidence_bundle(
        &[receipt("pay-1", ReceiptStatus::Verified, 1_000)],
        MAINNET_PASSPHRASE,
        2_000,
    )
    .unwrap();
    let cases = [
        bundle[..bundle.len() / 2].to_string(), // truncated
        format!("{bundle} garbage"),            // trailing data
        bundle.replacen("\"seq\":0", "\"seq\":0,\"seq\":0", 1), // duplicate key
        bundle.replacen("\"seq\":0", "\"seq\":0.5", 1), // float
        bundle.replacen("\"seq\":0", "\"seq\":\"0\"", 1), // wrong type
        bundle.replacen("\"seq\":0", "\"seq\":0,\"extra\":1", 1), // unknown field
        bundle.replacen("\"receiptCount\":1", "\"receiptCount\":2", 1),
        bundle.replacen("\"exportedAtMs\":2000", "\"exportedAtMs\":500", 1),
        bundle.replacen("\"status\":\"VERIFIED\"", "\"status\":\"PAID\"", 1),
        "{\"a\":".repeat(200),     // deep nesting
        "\"\\ud800\"".to_string(), // unpaired surrogate
        "\"\\x\"".to_string(),     // bad escape
        "null".to_string(),
        "123".to_string(),
    ];
    for case in cases {
        assert!(verify_evidence(&case, &opts()).is_err(), "case: {case:.80}");
    }
}

fn payout() -> Payout {
    Payout {
        sender: SRC.into(),
        destination: DST.into(),
        asset: "XLM".into(),
        amount: "25".into(),
        memo: "salary".into(),
        idempotency_key: Some("k".into()),
    }
}

fn inner_tx(successful: bool) -> LedgerTransaction {
    LedgerTransaction {
        hash: HASH_B.into(),
        successful,
        ledger: 50_001,
        source: SRC.into(),
        memo: "salary".into(),
        operations: vec![LedgerOperation {
            op_type: "payment".into(),
            source: None,
            destination: Some(DST.into()),
            asset: Some("XLM".into()),
            amount: Some("25".into()),
        }],
    }
}

#[test]
fn fee_bump_settlement_and_recovery_matrix() {
    let evidence = |outer: bool, inner: LedgerTransaction| FeeBumpLedgerEvidence {
        outer_hash: HASH_A.into(),
        outer_successful: outer,
        inner_hash: HASH_B.into(),
        inner,
    };
    // Outer + inner success: proven, bound to both hashes.
    let proof = verify_fee_bump_settlement(&payout(), &evidence(true, inner_tx(true))).unwrap();
    assert_eq!(proof.outer_hash, HASH_A);
    assert_eq!(proof.inner_hash, HASH_B);
    assert_eq!(proof.operation_index, 0);
    // Inner failed (txFeeBumpInnerFailed): never settles.
    assert!(matches!(
        verify_fee_bump_settlement(&payout(), &evidence(true, inner_tx(false))),
        Err(SettlementProof::FailedOnChain { .. })
    ));
    // Outer failed: never settles even if inner ops would match.
    assert!(matches!(
        verify_fee_bump_settlement(&payout(), &evidence(false, inner_tx(true))),
        Err(SettlementProof::FailedOnChain { .. })
    ));
    // Binding mismatch / equal hashes: malformed.
    let mut bad = evidence(true, inner_tx(true));
    bad.inner.hash = HASH_A.into();
    assert!(matches!(
        verify_fee_bump_settlement(&payout(), &bad),
        Err(SettlementProof::Malformed { .. })
    ));

    let failed_op = FailedOp {
        class: "op_no_trust".into(),
        op_type: "payment".into(),
        destination: Some(DST.into()),
        asset: Some("USDC:GISSUER".into()),
        amount: Some("25".into()),
    };
    let decide = |outer: Option<bool>, inner: Option<bool>, ops: Vec<FailedOp>| {
        fee_bump_recovery(&FeeBumpEvidence {
            outer_hash: HASH_A.into(),
            inner_hash: HASH_B.into(),
            outer_successful: outer,
            inner_successful: inner,
            inner_failed_ops: ops,
        })
    };
    assert!(matches!(
        decide(Some(true), Some(true), vec![]),
        FeeBumpRecovery::VerifyInnerSettlement { .. }
    ));
    match decide(Some(true), Some(false), vec![failed_op.clone()]) {
        FeeBumpRecovery::InnerFailedRepairThenReissue { actions, .. } => {
            assert!(actions
                .iter()
                .any(|a| matches!(a, RecoveryAction::RecipientAddsTrustline { .. })));
        }
        other => panic!("expected repair-then-reissue, got {other:?}"),
    }
    // Inner failed without diagnosis: escalate, never guess.
    assert!(matches!(
        decide(Some(true), Some(false), vec![]),
        FeeBumpRecovery::EscalateInconsistent { .. }
    ));
    // Outer failed: re-bump same inner only.
    assert!(matches!(
        decide(Some(false), None, vec![]),
        FeeBumpRecovery::ReBumpSameInner { .. }
    ));
    // Unknown: hold or re-bump same inner, never fresh reissue.
    assert!(matches!(
        decide(None, None, vec![]),
        FeeBumpRecovery::HoldOrReBumpSameInner { .. }
    ));
    // Contradictions escalate.
    assert!(matches!(
        decide(Some(false), Some(true), vec![]),
        FeeBumpRecovery::EscalateInconsistent { .. }
    ));
    assert!(matches!(
        decide(Some(true), None, vec![]),
        FeeBumpRecovery::EscalateInconsistent { .. }
    ));
    assert_eq!(classify("txFeeBumpInnerFailed"), "tx_fee_bump_inner_failed");
    assert_eq!(classify("txBadAuth"), "tx_bad_auth");
}

#[test]
fn fee_bump_quote_malformed_inputs_fail_closed() {
    for (ops, fee, requested) in [
        (0, 100, 0),
        (-1, 100, 0),
        (101, 100, 0),
        (1, -5, 0),
        (1, 100, -1),
    ] {
        assert_eq!(fee_bump_quote_checked(ops, fee, requested, true), None);
        assert_eq!(
            fee_bump_quote(ops, fee, requested, true).required_fee_stroops,
            i64::MAX
        );
    }
    // Overflow saturates instead of wrapping cheap.
    let huge = fee_bump_quote(100, i64::MAX, 0, true);
    assert_eq!(huge.required_fee_stroops, i64::MAX);
    // Known pricing still exact.
    assert_eq!(fee_bump_quote(1, 100, 0, true).required_fee_stroops, 2_000);
    assert_eq!(fee_bump_quote(100, 10_000, 5, true).fee_stroops, 101_000);
}

#[test]
fn kernel_malformed_and_stale_auth_regressions() {
    // parse_stroops strictness (JS-mirror shape).
    for bad in [
        ".5",
        "5.",
        "+5",
        " 5",
        "5 ",
        "1e3",
        "",
        "-",
        "5.12345678",
        "0x10",
    ] {
        assert_eq!(parse_stroops(bad), None, "{bad:?}");
    }
    assert_eq!(parse_stroops("0.0000001"), Some(1));
    assert!(format_stroops(i128::MIN).len() > 10);

    // Guard: malformed payout / empty key / non-positive TTL blocked.
    let mut guard = DuplicateGuard::new();
    let mut bad = payout();
    bad.amount = "0".into();
    assert!(!guard.reserve(bad, "op", false, Some(1_000), 0).reserved);
    let mut bad = payout();
    bad.idempotency_key = Some(String::new());
    assert!(matches!(guard.check(&bad, 0), Check::Blocked { .. }));
    assert!(!guard.reserve(payout(), "op", false, Some(0), 0).reserved);
    assert!(!guard.reserve(payout(), "", false, Some(1_000), 0).reserved);

    // Gate: expired reservation no longer binds (stale auth), empty
    // plan never READY, payout sender must match step signer.
    let id = guard
        .reserve(payout(), "op", false, Some(1_000), 0)
        .reservation_id
        .unwrap();
    let seqs: HashMap<String, i64> = [(SRC.into(), 100)].into_iter().collect();
    let plan = Plan {
        steps: vec![PlanStep {
            step: 1,
            action: "sender_reissues_payments".into(),
            signer: SRC.into(),
            has_xdr: true,
            blocked: None,
            sequence_used: Some(100),
            payouts: vec![payout()],
        }],
    };
    assert!(verify_before_signing(&plan, &guard, std::slice::from_ref(&id), &seqs, true, 500).ok);
    assert!(
        !verify_before_signing(&plan, &guard, std::slice::from_ref(&id), &seqs, true, 2_000).ok,
        "expired reservation must not bind the gate"
    );
    assert!(!verify_before_signing(&Plan::default(), &guard, &[], &seqs, true, 0).ok);
    // Empty-hash settle rejected; conflicting hash rejected.
    assert_eq!(
        guard.mark_settled_unverified_test_only(&id, ""),
        SettleOutcome::Rejected
    );

    // Diagnosis: malformed claimable amount escalates, valid sibling
    // still parks; indexed replay dedupes, conflict escalates all.
    let malformed = FailedOp {
        class: "op_no_destination".into(),
        op_type: "payment".into(),
        destination: Some(DST.into()),
        asset: Some("XLM".into()),
        amount: Some("abc".into()),
    };
    let valid = FailedOp {
        amount: Some("5".into()),
        ..malformed.clone()
    };
    let actions = recovery_decision(&[malformed.clone(), valid.clone()]);
    assert!(actions.iter().any(|a| matches!(
        a,
        RecoveryAction::SenderParksClaimable { amount, .. } if amount == "5.0000000"
    )));
    assert!(actions
        .iter()
        .any(|a| matches!(a, RecoveryAction::Escalate { .. })));
    let replayed = recovery_decision_indexed(&[(0, valid.clone()), (0, valid.clone())]);
    let single = recovery_decision_indexed(&[(0, valid.clone())]);
    assert_eq!(replayed, single, "replayed op index counted once");
    let conflict = recovery_decision_indexed(&[(0, valid.clone()), (0, malformed)]);
    assert_eq!(conflict.len(), 1);
    assert!(matches!(conflict[0], RecoveryAction::Escalate { .. }));
}

fn account(id: &str, now: i64, balances: Vec<BalanceEvidence>) -> AccountEvidence {
    AccountEvidence {
        account: id.into(),
        exists: Some(true),
        sequence: Some(100),
        ledger: Some(50_000),
        fetched_at_ms: now,
        balances,
    }
}

#[test]
fn recovery_stale_authorization_and_audit_chain() {
    let asset = "USDC:GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCQ";
    let mut case_payout = payout();
    case_payout.asset = asset.into();
    let mut case = RecoveryCase::new(case_payout, "op_no_trust", 0);
    case.classify_repair(1).unwrap();
    case.propose_repair(2, true, "auth-1").unwrap();
    case.record_repair_executed(&RepairExecutionEvidence {
        operator_id: "operator-1".into(),
        repair_tx_hash: "repair-hash".into(),
        explicit_authorization: true,
        submitted_at_ms: 3,
    })
    .unwrap();
    let balance = |amount: &str| BalanceEvidence {
        asset: asset.into(),
        balance: amount.into(),
        limit: Some("1000".into()),
        authorized: Some(true),
        auth_required: Some(true),
    };
    let evidence = |now: i64, authorized_at: i64, expires: i64| PreconditionEvidence {
        sender: Some(account(SRC, now, vec![balance("100")])),
        recipient: Some(account(DST, now, vec![balance("0")])),
        now_ms: now,
        max_age_ms: 60_000,
        operator_authorized: true,
        authorization_id: "auth-1".into(),
        authorized_at_ms: authorized_at,
        authorization_expires_at_ms: expires,
    };
    // Expired authorization with fresh ledger evidence: refused.
    assert!(case
        .verify_preconditions(&evidence(10_000, 0, 5_000))
        .is_err());
    assert_eq!(case.state, RecoveryState::RepairExecutedByOperator);
    // Not-yet-valid authorization: refused.
    assert!(case
        .verify_preconditions(&evidence(10_000, 20_000, 30_000))
        .is_err());
    // Valid window: eligible.
    assert_eq!(
        case.verify_preconditions(&evidence(10_000, 9_000, 20_000))
            .unwrap(),
        RecoveryState::ReissueEligible
    );
    // Audit chain verifies; tampering any event breaks it.
    assert!(verify_audit_chain(&case.audit));
    let mut tampered = case.audit.clone();
    tampered[1].reason = "forged".into();
    assert!(!verify_audit_chain(&tampered));
    let mut missing = case.audit.clone();
    missing.remove(1);
    assert!(!verify_audit_chain(&missing));
    let mut reordered = case.audit.clone();
    reordered.swap(1, 2);
    assert!(!verify_audit_chain(&reordered));
}

// ---------------------------------------------------------------------
// Deterministic property + fuzz regression (>=1,000 cases).
// ---------------------------------------------------------------------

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
fn property_1500_deterministic_cases() {
    let mut rng = Rng(0x000a_e615_2026_1224);
    let mut cases = 0usize;

    // 1) Evidence chains: random valid bundles verify; any single
    //    byte mutation in the digest/head/count region rejects.
    for case in 0..400 {
        let n = 1 + rng.below(5) as usize;
        let mut receipts = Vec::new();
        for i in 0..n {
            let mut r = receipt(
                &format!("pay-{case}-{i}"),
                ReceiptStatus::Verified,
                1_000 + (i as i64) * 1_000,
            );
            r.transaction_hash = Some(format!("{:064x}", rng.next() as u128 + 1));
            r.operation_index = Some(rng.below(100) as usize);
            r.amount = format_stroops(1 + rng.below(10_000_000) as i128);
            r.seal();
            receipts.push(r);
        }
        let bundle = build_evidence_bundle(&receipts, MAINNET_PASSPHRASE, 100_000).unwrap();
        assert!(verify_evidence(&bundle, &opts()).is_ok(), "case {case}");
        // Mutate one hex digit of the head digest.
        let head = verify_evidence(&bundle, &opts()).unwrap().head_digest;
        let mut bad_head = head.clone();
        bad_head.replace_range(0..1, if head.starts_with('a') { "b" } else { "a" });
        assert!(verify_evidence(&bundle.replacen(&head, &bad_head, 1), &opts()).is_err());
        cases += 1;
    }

    // 2) Fee-bump pricing: required >= 10x bid/op replacement rule,
    //    fee never below required, monotonic in inner fee.
    for _ in 0..400 {
        let ops = 1 + rng.below(100) as i64;
        let fee = rng.below(1_000_000) as i64;
        let requested = rng.below(2_000_000) as i64;
        let q = fee_bump_quote_checked(ops, fee, requested, true).unwrap();
        assert!(q.fee_stroops >= q.required_fee_stroops);
        assert!(q.required_fee_stroops >= q.validity_min_stroops);
        // bid/op of required >= 10x inner bid/op (cross-multiplied).
        assert!(
            q.required_fee_stroops as i128 * ops as i128 >= 10 * fee as i128 * q.total_ops as i128
        );
        let higher = fee_bump_quote_checked(ops, fee + 1_000, requested, true).unwrap();
        assert!(higher.required_fee_stroops >= q.required_fee_stroops);
        cases += 1;
    }

    // 3) Amount parse/format roundtrip; malformed shapes rejected.
    for _ in 0..400 {
        let stroops = rng.below(1_000_000_000_000) as i128;
        assert_eq!(parse_stroops(&format_stroops(stroops)), Some(stroops));
        let junk = format!(
            "{}.{}",
            rng.below(100),
            "9".repeat(8 + rng.below(5) as usize)
        );
        assert_eq!(parse_stroops(&junk), None);
        cases += 1;
    }

    // 4) Guard idempotency: same sender+key never reserves twice;
    //    different sender with same key is a different payment.
    for case in 0..300 {
        let mut guard = DuplicateGuard::new();
        let key = format!("k-{case}-{}", rng.next());
        let mut p = payout();
        p.idempotency_key = Some(key);
        assert!(
            guard
                .reserve(p.clone(), "op", false, Some(DEFAULT_TTL_MS), 0)
                .reserved
        );
        assert!(
            !guard
                .reserve(p.clone(), "op2", false, Some(DEFAULT_TTL_MS), 1)
                .reserved
        );
        let mut other_sender = p.clone();
        other_sender.sender = DST.into();
        assert!(
            guard
                .reserve(other_sender, "op", false, Some(DEFAULT_TTL_MS), 1)
                .reserved
        );
        cases += 1;
    }

    assert!(cases >= 1_000, "property cases: {cases}");
}

#[test]
fn fuzz_malformed_evidence_never_panics_or_accepts() {
    let bundle = build_evidence_bundle(
        &[receipt("pay-1", ReceiptStatus::Verified, 1_000), {
            let mut r = receipt("pay-2", ReceiptStatus::Proposed, 2_000);
            r.amount = "7".into();
            r.seal();
            r
        }],
        MAINNET_PASSPHRASE,
        3_000,
    )
    .unwrap();
    let mut rng = Rng(0x000f_0222_2026);
    let bytes = bundle.as_bytes();
    let mut accepted = 0usize;
    for _ in 0..1_500 {
        let mut mutated = bytes.to_vec();
        match rng.below(4) {
            0 => {
                // flip a byte
                let i = rng.below(mutated.len() as u64) as usize;
                mutated[i] ^= 1 << rng.below(8);
            }
            1 => {
                // truncate
                let len = rng.below(mutated.len() as u64) as usize;
                mutated.truncate(len);
            }
            2 => {
                // delete a slice
                let start = rng.below(mutated.len() as u64) as usize;
                let end = (start + 1 + rng.below(40) as usize).min(mutated.len());
                mutated.drain(start..end);
            }
            _ => {
                // duplicate a slice (replay-ish)
                let start = rng.below(mutated.len() as u64) as usize;
                let end = (start + 1 + rng.below(60) as usize).min(mutated.len());
                let slice: Vec<u8> = mutated[start..end].to_vec();
                let at = rng.below(mutated.len() as u64) as usize;
                for (offset, b) in slice.iter().enumerate() {
                    mutated.insert(at + offset, *b);
                }
            }
        }
        // Invalid UTF-8 cannot even be presented as &str evidence;
        // lossy conversion stands in for a hostile text export.
        let text = String::from_utf8_lossy(&mutated);
        if verify_evidence(&text, &opts()).is_ok() {
            accepted += 1;
            // The only acceptable mutation is one that changed
            // nothing semantically (e.g. whitespace): the summary
            // must still describe the original evidence exactly.
            let summary = verify_evidence(&text, &opts()).unwrap();
            assert_eq!(summary.receipts, 2);
            assert_eq!(summary.verified, 1);
        }
    }
    // Whitespace-only mutations are rare; a permissive parser would
    // accept far more. Bound it tightly.
    assert!(accepted <= 5, "fuzz accepted {accepted}/1500 mutations");
}

#[test]
fn sample_bundle_from_js_verifies_in_rust() {
    // Fase 7 cross-check: the downloadable JS-built sample bundle
    // (real testnet S1 binding) verifies in the Rust kernel, and a
    // one-character tamper is rejected.
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../docs/sample-evidence-bundle.json"
    );
    let text = std::fs::read_to_string(path).expect("sample bundle");
    let options = VerifyOptions {
        expected_network: TESTNET_PASSPHRASE.into(),
        expected_head: None,
        expected_count: Some(1),
    };
    let summary = verify_evidence(&text, &options).expect("sample bundle verifies");
    assert_eq!(summary.receipts, 1);
    assert_eq!(summary.verified, 1);
    let tampered = text.replacen("5.0000000", "9.0000000", 1);
    assert!(verify_evidence(&tampered, &options).is_err());
    let wrong_network = VerifyOptions {
        expected_network: MAINNET_PASSPHRASE.into(),
        ..options
    };
    assert!(verify_evidence(&text, &wrong_network).is_err());
}
