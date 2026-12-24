//! Task C: explicit submission/recovery states in the Rust kernel.
//! Uncertain evidence must never classify or transition to CONFIRMED
//! (or FAILED): reissuing an uncertain payout that settled pays twice.
use aegis_kernel::submission::{
    classify_submission, Lookup, SubmissionEvidence, SubmissionState, SubmissionTracker,
};

fn ev() -> SubmissionEvidence {
    SubmissionEvidence {
        submitted: Some(true),
        lookup: Lookup::NotChecked,
        record_successful: None,
        payout_proven: None,
        hash_matches: true,
        max_time: None,
        now_seconds: 1_000,
    }
}

#[test]
fn six_states_explicit() {
    let names = [
        SubmissionState::NotSubmitted,
        SubmissionState::Submitted,
        SubmissionState::Pending,
        SubmissionState::Confirmed,
        SubmissionState::Failed,
        SubmissionState::Unknown,
    ]
    .map(|s| s.as_str());
    assert_eq!(
        names,
        [
            "NOT_SUBMITTED",
            "SUBMITTED",
            "PENDING",
            "CONFIRMED",
            "FAILED",
            "UNKNOWN"
        ]
    );
    assert!(SubmissionState::Confirmed.is_terminal());
    assert!(SubmissionState::Failed.is_terminal());
    assert!(SubmissionState::Failed.safe_to_plan_recovery());
    assert!(!SubmissionState::Unknown.safe_to_plan_recovery());
    assert!(!SubmissionState::Pending.safe_to_plan_recovery());
    assert!(SubmissionState::NotSubmitted.safe_to_submit());
}

#[test]
fn classifier_matrix() {
    let mut e = ev();
    e.submitted = Some(false);
    assert_eq!(classify_submission(&e), SubmissionState::NotSubmitted);

    assert_eq!(classify_submission(&ev()), SubmissionState::Submitted);

    let mut e = ev();
    e.lookup = Lookup::NotFound;
    e.max_time = Some(2_000);
    assert_eq!(classify_submission(&e), SubmissionState::Pending);
    e.max_time = Some(500);
    assert_eq!(classify_submission(&e), SubmissionState::Failed);
    e.max_time = None;
    assert_eq!(classify_submission(&e), SubmissionState::Unknown);

    let mut e = ev();
    e.lookup = Lookup::Error;
    assert_eq!(classify_submission(&e), SubmissionState::Unknown);

    let mut e = ev();
    e.submitted = None;
    e.lookup = Lookup::NotFound;
    e.max_time = Some(500);
    assert_eq!(classify_submission(&e), SubmissionState::Unknown);

    let mut e = ev();
    e.lookup = Lookup::Found;
    e.record_successful = Some(true);
    e.payout_proven = Some(true);
    assert_eq!(classify_submission(&e), SubmissionState::Confirmed);
    e.payout_proven = None; // transaction-level only
    assert_eq!(classify_submission(&e), SubmissionState::Confirmed);
    e.payout_proven = Some(false); // successful tx, payout unproven
    assert_eq!(classify_submission(&e), SubmissionState::Unknown);
    e.hash_matches = false;
    e.payout_proven = Some(true);
    assert_eq!(classify_submission(&e), SubmissionState::Unknown);
    e.hash_matches = true;
    e.record_successful = Some(false);
    assert_eq!(classify_submission(&e), SubmissionState::Failed);
    e.record_successful = None;
    assert_eq!(classify_submission(&e), SubmissionState::Unknown);
}

#[test]
fn tracker_legal_path_and_sticky_terminals() {
    let mut t = SubmissionTracker::new();
    assert_eq!(t.state(), SubmissionState::NotSubmitted);
    let mut proof = ev();
    proof.lookup = Lookup::Found;
    proof.record_successful = Some(true);
    proof.payout_proven = Some(true);
    assert!(t.confirm(&proof).is_err(), "never submitted");
    assert_eq!(t.mark_submitted().unwrap(), SubmissionState::Submitted);
    assert!(t.mark_submitted().is_err(), "duplicate submission refused");
    assert_eq!(t.mark_pending().unwrap(), SubmissionState::Pending);
    let mut unproven = proof;
    unproven.payout_proven = Some(false);
    assert!(t.confirm(&unproven).is_err());
    assert_eq!(t.state(), SubmissionState::Pending);
    assert_eq!(t.confirm(&proof).unwrap(), SubmissionState::Confirmed);
    assert!(t.mark_unknown("late error").is_err());
    assert!(t.observe(SubmissionState::Failed).is_err());
    assert_eq!(t.state(), SubmissionState::Confirmed);
}

#[test]
fn tracker_unknown_holds_until_proof_or_expiry() {
    let mut t = SubmissionTracker::new();
    t.mark_submitted().unwrap();
    t.mark_unknown("horizon timeout").unwrap();
    assert_eq!(t.state(), SubmissionState::Unknown);
    assert!(t.observe(SubmissionState::NotSubmitted).is_err());
    assert!(t.observe(SubmissionState::Confirmed).is_err());
    let mut not_expired = ev();
    not_expired.lookup = Lookup::NotFound;
    not_expired.max_time = Some(2_000);
    assert!(t.fail(&not_expired).is_err(), "uncertain is never FAILED");
    let mut expired = not_expired;
    expired.max_time = Some(500);
    assert_eq!(t.fail(&expired).unwrap(), SubmissionState::Failed);
    assert!(t.state().safe_to_plan_recovery());
}
