//! P0 regression tests written against the pre-fix public API, so the
//! same file fails on the vulnerable kernel (58f5356) and passes after
//! the security-hardening fixes. Acceptance evidence, 24 Dec 2026.
use aegis_kernel::diagnosis::{recovery_decision, FailedOp, RecoveryAction};
use aegis_kernel::gate::{verify_before_signing, Plan, PlanStep};
use aegis_kernel::guard::{DuplicateGuard, Payout, DEFAULT_TTL_MS};
use std::collections::HashMap;

const SRC: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DST: &str = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ";

fn payout() -> Payout {
    Payout {
        sender: SRC.into(),
        destination: DST.into(),
        asset: "XLM".into(),
        amount: "5".into(),
        memo: "salary".into(),
        idempotency_key: Some("k".into()),
    }
}

#[test]
fn p0_missing_sequence_metadata_never_ready() {
    let mut g = DuplicateGuard::new();
    let id = g
        .reserve(payout(), "op", false, Some(DEFAULT_TTL_MS), 0)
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
            sequence_used: None,
            payouts: vec![payout()],
        }],
    };
    let v = verify_before_signing(&plan, &g, &[id], &seqs, true, 1);
    assert!(!v.ok, "XDR without sequence metadata must fail closed");
    assert_ne!(v.label, "READY FOR HUMAN SIGNING");
}

#[test]
fn p0_unknown_and_bad_auth_never_reissued() {
    for class in ["unknown", "op_bad_auth", "ambiguous"] {
        let actions = recovery_decision(&[FailedOp {
            class: class.into(),
            op_type: "payment".into(),
            destination: Some(DST.into()),
            asset: Some("XLM".into()),
            amount: Some("1".into()),
        }]);
        assert!(
            !actions
                .iter()
                .any(|a| matches!(a, RecoveryAction::SenderReissues { .. })),
            "{class} must never be automatically reissued"
        );
    }
}
