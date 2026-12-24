//! Submission / recovery outcome states — explicit, fail-closed.
//!
//! One payout submission is in exactly one of six states:
//! `NOT_SUBMITTED`, `SUBMITTED`, `PENDING`, `CONFIRMED`, `FAILED`,
//! `UNKNOWN`. This is the Rust kernel mirror of the JS transport
//! classifier (`src/engines/submission-state.mjs`); the semantics are
//! identical and tested on both sides.
//!
//! * `NOT_SUBMITTED` — no submission attempt recorded. The only state
//!   a gate-authorized submission may start from, and never reached
//!   again once submitted: a submission cannot be un-sent.
//! * `SUBMITTED` — handed to the network/operator submitter, ledger
//!   outcome not checked yet. Never reissue.
//! * `PENDING` — looked up, not in the ledger yet, timebounds alive:
//!   it may still land. Never reissue.
//! * `CONFIRMED` — ledger evidence: successful transaction, and when
//!   a payout is bound, an exactly matching payment operation proven
//!   by [`crate::settlement`]. Terminal.
//! * `FAILED` — ledger evidence: included unsuccessful, or timebounds
//!   expired with no ledger record (can never land). Terminal; the
//!   only state recovery/reissue planning may start from.
//! * `UNKNOWN` — evidence missing, stale, contradictory or ambiguous.
//!   Never `CONFIRMED`, never `FAILED`, never safe to retry: reissuing
//!   an uncertain payout that actually settled pays twice.

/// The six explicit submission states.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubmissionState {
    NotSubmitted,
    Submitted,
    Pending,
    Confirmed,
    Failed,
    Unknown,
}

impl SubmissionState {
    pub fn as_str(&self) -> &'static str {
        match self {
            SubmissionState::NotSubmitted => "NOT_SUBMITTED",
            SubmissionState::Submitted => "SUBMITTED",
            SubmissionState::Pending => "PENDING",
            SubmissionState::Confirmed => "CONFIRMED",
            SubmissionState::Failed => "FAILED",
            SubmissionState::Unknown => "UNKNOWN",
        }
    }

    pub fn is_terminal(&self) -> bool {
        matches!(self, SubmissionState::Confirmed | SubmissionState::Failed)
    }

    /// Recovery/reissue planning may start only from proven `FAILED`.
    pub fn safe_to_plan_recovery(&self) -> bool {
        *self == SubmissionState::Failed
    }

    /// The original submission may start only from `NOT_SUBMITTED`
    /// (and only through the final gate).
    pub fn safe_to_submit(&self) -> bool {
        *self == SubmissionState::NotSubmitted
    }
}

/// What a ledger lookup actually established.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lookup {
    NotChecked,
    NotFound,
    Error,
    Found,
}

/// Evidence offered to the classifier. `None` means *unknown*, never
/// a default: unknown submission, unknown success flag and unknown
/// payout proof all fail closed to `UNKNOWN`.
#[derive(Debug, Clone, Copy)]
pub struct SubmissionEvidence {
    /// `Some(false)` = provably never attempted, `None` = unknown.
    pub submitted: Option<bool>,
    pub lookup: Lookup,
    /// Ledger record's `successful` flag when a record was found.
    pub record_successful: Option<bool>,
    /// Whether the bound payout was proven from the ledger operation
    /// evidence. `None` = no payout bound (transaction-level only).
    pub payout_proven: Option<bool>,
    /// `false` = the ledger record is for a different transaction.
    pub hash_matches: bool,
    /// Envelope maxTime (unix seconds), when known.
    pub max_time: Option<i64>,
    pub now_seconds: i64,
}

impl Default for SubmissionEvidence {
    fn default() -> Self {
        SubmissionEvidence {
            submitted: None,
            lookup: Lookup::NotChecked,
            record_successful: None,
            payout_proven: None,
            hash_matches: true,
            max_time: None,
            now_seconds: 0,
        }
    }
}

/// Classify one submission from evidence. Uncertain evidence never
/// classifies as `Confirmed` or `Failed`.
pub fn classify_submission(ev: &SubmissionEvidence) -> SubmissionState {
    if ev.submitted == Some(false) && ev.lookup != Lookup::Found {
        return SubmissionState::NotSubmitted;
    }
    if ev.lookup == Lookup::Found {
        if !ev.hash_matches {
            return SubmissionState::Unknown;
        }
        return match ev.record_successful {
            Some(true) => match ev.payout_proven {
                // Successful tx that does not prove THIS payout is
                // not confirmation of this payout.
                Some(false) => SubmissionState::Unknown,
                _ => SubmissionState::Confirmed,
            },
            Some(false) => SubmissionState::Failed,
            None => SubmissionState::Unknown,
        };
    }
    match ev.submitted {
        None => SubmissionState::Unknown,
        Some(false) => SubmissionState::NotSubmitted,
        Some(true) => match ev.lookup {
            Lookup::Error => SubmissionState::Unknown,
            Lookup::NotChecked => SubmissionState::Submitted,
            Lookup::Found => SubmissionState::Unknown, // handled above
            Lookup::NotFound => match ev.max_time {
                None => SubmissionState::Unknown,
                Some(max) if ev.now_seconds > max => SubmissionState::Failed,
                Some(_) => SubmissionState::Pending,
            },
        },
    }
}

/// Stateful tracker: legal transitions only, evidence-gated terminal
/// states, duplicate submission refused.
#[derive(Debug, Clone)]
pub struct SubmissionTracker {
    state: SubmissionState,
    pub audit: Vec<(SubmissionState, SubmissionState, bool, String)>,
}

impl Default for SubmissionTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl SubmissionTracker {
    pub fn new() -> Self {
        SubmissionTracker {
            state: SubmissionState::NotSubmitted,
            audit: vec![(
                SubmissionState::NotSubmitted,
                SubmissionState::NotSubmitted,
                true,
                "tracker created; nothing submitted".into(),
            )],
        }
    }

    pub fn state(&self) -> SubmissionState {
        self.state
    }

    fn reject(&mut self, reason: &str) -> Result<SubmissionState, String> {
        self.audit
            .push((self.state, self.state, false, reason.into()));
        Err(reason.into())
    }

    fn move_to(&mut self, to: SubmissionState, reason: &str) -> Result<SubmissionState, String> {
        let from = self.state;
        self.state = to;
        self.audit.push((from, to, true, reason.into()));
        Ok(to)
    }

    pub fn mark_submitted(&mut self) -> Result<SubmissionState, String> {
        if self.state != SubmissionState::NotSubmitted {
            return self.reject("duplicate submission refused: one payout, one submission");
        }
        self.move_to(
            SubmissionState::Submitted,
            "submission recorded; outcome not yet known",
        )
    }

    pub fn mark_pending(&mut self) -> Result<SubmissionState, String> {
        if !matches!(
            self.state,
            SubmissionState::Submitted | SubmissionState::Unknown
        ) {
            return self.reject("PENDING only from SUBMITTED/UNKNOWN");
        }
        self.move_to(
            SubmissionState::Pending,
            "looked up, not in ledger yet, timebounds alive",
        )
    }

    pub fn mark_unknown(&mut self, reason: &str) -> Result<SubmissionState, String> {
        if self.state.is_terminal() {
            return self.reject("terminal state cannot be overwritten by UNKNOWN");
        }
        if self.state == SubmissionState::NotSubmitted {
            return self.reject("nothing submitted; state is NOT_SUBMITTED, not UNKNOWN");
        }
        self.move_to(SubmissionState::Unknown, reason)
    }

    /// `CONFIRMED` only when the evidence independently classifies
    /// as confirmed. Uncertain evidence is refused, state unchanged.
    pub fn confirm(&mut self, ev: &SubmissionEvidence) -> Result<SubmissionState, String> {
        if self.state.is_terminal() {
            return self.reject("terminal state; duplicate confirmation refused");
        }
        if self.state == SubmissionState::NotSubmitted {
            return self.reject("cannot confirm a payout that was never submitted");
        }
        let mut ev = *ev;
        ev.submitted = Some(true);
        if classify_submission(&ev) != SubmissionState::Confirmed {
            return self.reject("confirmation refused: evidence does not prove CONFIRMED");
        }
        self.move_to(
            SubmissionState::Confirmed,
            "ledger evidence proves settlement",
        )
    }

    /// `FAILED` only on ledger failure or proven expiry.
    pub fn fail(&mut self, ev: &SubmissionEvidence) -> Result<SubmissionState, String> {
        if self.state.is_terminal() {
            return self.reject("terminal state; cannot re-fail");
        }
        if self.state == SubmissionState::NotSubmitted {
            return self.reject("cannot fail a payout that was never submitted");
        }
        let mut ev = *ev;
        ev.submitted = Some(true);
        if classify_submission(&ev) != SubmissionState::Failed {
            return self.reject("failure refused: uncertain evidence is never FAILED");
        }
        self.move_to(
            SubmissionState::Failed,
            "ledger evidence proves failure/expiry",
        )
    }

    /// Reconcile with a fresh classification. Terminal states are
    /// sticky; backwards moves and bare terminal observations are
    /// refused.
    pub fn observe(&mut self, next: SubmissionState) -> Result<SubmissionState, String> {
        if self.state.is_terminal() {
            if next == self.state {
                return Ok(self.state);
            }
            return self.reject("terminal state cannot be overwritten by observation");
        }
        if next == SubmissionState::NotSubmitted && self.state != SubmissionState::NotSubmitted {
            return self.reject("a submitted payout can never return to NOT_SUBMITTED");
        }
        if next.is_terminal() {
            return self.reject("terminal states require evidence-gated confirm()/fail()");
        }
        if next == self.state {
            return Ok(self.state);
        }
        self.move_to(next, "observed")
    }
}
