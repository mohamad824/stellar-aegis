//! Fee-bump replace-by-fee pricing and fee-bump/inner-transaction
//! recovery handling.
//!
//! Pricing: replacing a queued transaction needs bid-per-op >= 10x
//! the queued bid-per-op; the fee bump itself counts as one extra
//! operation. Inner + 100 stroops is never enough. Malformed inputs
//! (zero/negative ops or fees) never produce a cheap quote: the
//! checked API returns `None`, the legacy wrapper fails closed with
//! an unpayable required fee instead of dividing by zero or wrapping.
//!
//! Recovery: a fee-bump envelope and its inner transaction have
//! separate outcomes, and confusing them double-pays or strands
//! payments:
//! * outer landed + inner succeeded -> settlement candidate (verify
//!   the inner operations, bound to the outer hash);
//! * outer landed + inner failed (`txFeeBumpInnerFailed`) -> the
//!   inner sequence is consumed; diagnose the *inner* op failures,
//!   repair, then reissue as a fresh transaction — re-bumping the
//!   same inner can never land;
//! * outer failed (fee source auth/insufficient fee) -> the inner
//!   was not included by this envelope but may still land via the
//!   original or another bump; re-bump the *same* inner, never
//!   fresh-reissue (that is the double-pay path);
//! * outcome unknown -> hold or re-bump the same inner (safe: an
//!   inner lands at most once); never fresh-reissue while uncertain.

use crate::diagnosis::{recovery_decision, FailedOp, RecoveryAction};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeeBumpQuote {
    pub inner_ops: i64,
    pub inner_fee_stroops: i64,
    pub total_ops: i64,
    pub validity_min_stroops: i64,
    pub replacement_min_stroops: Option<i64>,
    pub required_fee_stroops: i64,
    pub fee_stroops: i64,
}

fn ceil_div(a: i128, b: i128) -> i128 {
    (a + b - 1) / b
}

fn saturate_i64(v: i128) -> i64 {
    v.clamp(i64::MIN as i128, i64::MAX as i128) as i64
}

/// Checked fee-bump quote. `None` for malformed input: inner ops
/// outside 1..=100 (Stellar transaction operation limit), negative
/// fees, or arithmetic that cannot be represented. Required fees
/// saturate at `i64::MAX` rather than wrapping to a cheap quote.
pub fn fee_bump_quote_checked(
    inner_ops: i64,
    inner_fee_stroops: i64,
    requested_fee_stroops: i64,
    replacing_queued: bool,
) -> Option<FeeBumpQuote> {
    if !(1..=100).contains(&inner_ops) || inner_fee_stroops < 0 || requested_fee_stroops < 0 {
        return None;
    }
    let total_ops = inner_ops + 1;
    let validity_min = (100i128 * total_ops as i128)
        .max(ceil_div(inner_fee_stroops as i128, inner_ops as i128) * total_ops as i128);
    let replacement_min = ceil_div(
        10 * inner_fee_stroops as i128 * total_ops as i128,
        inner_ops as i128,
    );
    let required = if replacing_queued {
        validity_min.max(replacement_min)
    } else {
        validity_min
    };
    Some(FeeBumpQuote {
        inner_ops,
        inner_fee_stroops,
        total_ops,
        validity_min_stroops: saturate_i64(validity_min),
        replacement_min_stroops: replacing_queued.then(|| saturate_i64(replacement_min)),
        required_fee_stroops: saturate_i64(required),
        fee_stroops: requested_fee_stroops.max(saturate_i64(required)),
    })
}

/// Legacy infallible wrapper. Malformed input fails closed: the
/// required fee is `i64::MAX`, so no caller can accidentally submit
/// an underpriced or nonsensical bump built from garbage inputs.
pub fn fee_bump_quote(
    inner_ops: i64,
    inner_fee_stroops: i64,
    requested_fee_stroops: i64,
    replacing_queued: bool,
) -> FeeBumpQuote {
    fee_bump_quote_checked(
        inner_ops,
        inner_fee_stroops,
        requested_fee_stroops,
        replacing_queued,
    )
    .unwrap_or(FeeBumpQuote {
        inner_ops,
        inner_fee_stroops,
        total_ops: inner_ops.saturating_add(1),
        validity_min_stroops: i64::MAX,
        replacement_min_stroops: replacing_queued.then_some(i64::MAX),
        required_fee_stroops: i64::MAX,
        fee_stroops: i64::MAX,
    })
}

/// Observed outcome of a fee-bump envelope and its inner transaction.
/// `None` means the outcome could not be read (not found / Horizon
/// unknown) — unknown is never treated as failed or succeeded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeeBumpEvidence {
    pub outer_hash: String,
    pub inner_hash: String,
    pub outer_successful: Option<bool>,
    pub inner_successful: Option<bool>,
    /// Classified inner operation failures (diagnosis classes), only
    /// meaningful when the inner transaction failed on-chain.
    pub inner_failed_ops: Vec<FailedOp>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeeBumpRecovery {
    /// Outer + inner succeeded: verify inner operations against the
    /// payout (settlement::verify_fee_bump_settlement) before any
    /// reservation is marked settled.
    VerifyInnerSettlement {
        outer_hash: String,
        inner_hash: String,
    },
    /// Outer landed, inner failed: sequence consumed. Ordered repair
    /// actions from the inner op diagnosis; reissue only as a fresh
    /// transaction after repair verification.
    InnerFailedRepairThenReissue {
        actions: Vec<RecoveryAction>,
        inner_hash: String,
    },
    /// Outer envelope failed: inner not included by this envelope and
    /// may still land. Re-bump the identical inner (fix fee source /
    /// raise fee); a fresh reissue would risk double-pay.
    ReBumpSameInner { reason: String },
    /// Outcome unknown: hold, or re-bump the identical inner (it can
    /// land at most once). Fresh reissue is forbidden while uncertain.
    HoldOrReBumpSameInner { reason: String },
    /// Evidence contradicts itself (e.g. outer failed but inner
    /// claims success under this envelope, empty/equal hashes):
    /// manual review, no automatic action.
    EscalateInconsistent { reason: String },
}

pub fn fee_bump_recovery(evidence: &FeeBumpEvidence) -> FeeBumpRecovery {
    if evidence.outer_hash.is_empty()
        || evidence.inner_hash.is_empty()
        || evidence.outer_hash == evidence.inner_hash
    {
        return FeeBumpRecovery::EscalateInconsistent {
            reason: "fee-bump evidence needs distinct non-empty outer and inner hashes".into(),
        };
    }
    match (evidence.outer_successful, evidence.inner_successful) {
        (Some(true), Some(true)) => FeeBumpRecovery::VerifyInnerSettlement {
            outer_hash: evidence.outer_hash.clone(),
            inner_hash: evidence.inner_hash.clone(),
        },
        (Some(true), Some(false)) => {
            if evidence.inner_failed_ops.is_empty() {
                return FeeBumpRecovery::EscalateInconsistent {
                    reason: "inner transaction failed but no inner operation diagnosis was \
                             supplied; manual review before any reissue"
                        .into(),
                };
            }
            FeeBumpRecovery::InnerFailedRepairThenReissue {
                actions: recovery_decision(&evidence.inner_failed_ops),
                inner_hash: evidence.inner_hash.clone(),
            }
        }
        (Some(false), Some(true)) => FeeBumpRecovery::EscalateInconsistent {
            reason: "outer fee-bump failed but inner claims success: the inner may have landed \
                     via a different envelope; verify settlement by the inner hash before any action"
                .into(),
        },
        (Some(false), _) => FeeBumpRecovery::ReBumpSameInner {
            reason: "fee-bump envelope failed (fee source auth/fee); inner not included by this \
                     envelope and may still land — re-bump the identical inner, never fresh-reissue"
                .into(),
        },
        (Some(true), None) => FeeBumpRecovery::EscalateInconsistent {
            reason: "outer fee-bump landed but inner outcome is unknown; read the inner result \
                     before deciding — neither settle nor reissue on partial evidence"
                .into(),
        },
        (None, _) => FeeBumpRecovery::HoldOrReBumpSameInner {
            reason: "fee-bump outcome unknown; hold or re-bump the identical inner (lands at most \
                     once) — fresh reissue while uncertain risks double-pay"
                .into(),
        },
    }
}
