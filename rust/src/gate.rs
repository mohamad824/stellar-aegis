//! Final gate before signing (SettleBack `verifyBeforeSigning`).
//!
//! Safe flow, in order: reserve every payout -> verify with those
//! reservation ids -> human signs outside Aegis -> mark settled per payout.
//! The gate BINDS the reservations: an unreserved plan never passes, because
//! check-only verdicts let two operators both see ok=true for one payment.
//! A blocked step or a step without unsigned XDR fails the gate; only a
//! pure operator step (top-up, funding source is the operator's choice) may
//! lack XDR. Stale sequences fail: unsigned XDR built hours ago must be
//! rebuilt, never signed as-is.

use crate::guard::{DuplicateGuard, Payout};
use std::collections::{HashMap, HashSet};

pub const OPERATOR_ONLY_ACTIONS: [&str; 1] = ["operator_tops_up_sender_before_retry"];

#[derive(Debug, Clone)]
pub struct PlanStep {
    pub step: u32,
    pub action: String,
    pub signer: String,
    pub has_xdr: bool,
    pub blocked: Option<String>,
    pub sequence_used: Option<i64>,
    pub payouts: Vec<Payout>,
}

#[derive(Debug, Clone, Default)]
pub struct Plan {
    pub steps: Vec<PlanStep>,
}

impl Plan {
    pub fn payouts(&self) -> Vec<&Payout> {
        self.steps.iter().flat_map(|s| s.payouts.iter()).collect()
    }
}

#[derive(Debug, Clone)]
pub struct GateVerdict {
    pub ok: bool,
    pub label: &'static str,
    pub reasons: Vec<String>,
    pub stale_steps: Vec<u32>,
    pub unverified_steps: Vec<u32>,
    pub blocked_steps: Vec<u32>,
    pub bound: bool,
    pub payouts: usize,
}

/// Sequence freshness: each signer's steps must consume consecutive
/// sequences starting at that signer's current sequence. FAIL-CLOSED
/// (audit 24 Dec 2026): a step carrying XDR but no `sequence_used`
/// metadata is UNVERIFIED — it counts as stale and fails the gate.
/// Missing metadata is never skipped; incomplete proof cannot produce
/// READY FOR HUMAN SIGNING.
pub fn stale_steps(plan: &Plan, current_sequences: &HashMap<String, i64>) -> Vec<u32> {
    let mut offset: HashMap<&str, i64> = HashMap::new();
    let mut stale = Vec::new();
    for s in &plan.steps {
        if !s.has_xdr {
            continue;
        }
        let Some(used) = s.sequence_used else {
            stale.push(s.step); // UNVERIFIED: no sequence metadata
            continue;
        };
        match current_sequences.get(&s.signer) {
            None => stale.push(s.step),
            Some(cur) if *cur < 0 || used < 0 => stale.push(s.step),
            Some(cur) => {
                let expected = cur + offset.get(s.signer.as_str()).copied().unwrap_or(0);
                *offset.entry(s.signer.as_str()).or_insert(0) += 1;
                if expected != used {
                    stale.push(s.step);
                }
            }
        }
    }
    stale
}

/// Steps whose XDR lacks sequence metadata (or whose signer sequence was
/// not fetched): freshness cannot be verified for them at all.
pub fn unverified_steps(plan: &Plan, current_sequences: &HashMap<String, i64>) -> Vec<u32> {
    plan.steps
        .iter()
        .filter(|s| {
            s.has_xdr
                && (s.sequence_used.is_none()
                    || s.sequence_used.is_some_and(|used| used < 0)
                    || current_sequences.get(&s.signer).is_none_or(|cur| *cur < 0))
        })
        .map(|s| s.step)
        .collect()
}

pub fn verify_before_signing(
    plan: &Plan,
    guard: &DuplicateGuard,
    reservation_ids: &[String],
    current_sequences: &HashMap<String, i64>,
    simulation_safe: bool,
) -> GateVerdict {
    let stale = stale_steps(plan, current_sequences);
    let blocked: Vec<u32> = plan
        .steps
        .iter()
        .filter(|s| {
            s.blocked.is_some()
                || (!s.has_xdr && !OPERATOR_ONLY_ACTIONS.contains(&s.action.as_str()))
        })
        .map(|s| s.step)
        .collect();

    // Bind: every payout held by exactly one supplied reservation id, and
    // every supplied id used exactly once.
    let payouts = plan.payouts();
    let mut used: HashSet<&str> = HashSet::new();
    let mut missing = 0usize;
    for payout in &payouts {
        match reservation_ids
            .iter()
            .find(|id| !used.contains(id.as_str()) && guard.holds(id, payout))
        {
            Some(id) => {
                used.insert(id.as_str());
            }
            None => missing += 1,
        }
    }
    let invalid = reservation_ids.len() - used.len();
    let bound = missing == 0 && invalid == 0;

    let unverified = unverified_steps(plan, current_sequences);
    let mut reasons = Vec::new();
    if !unverified.is_empty() {
        reasons.push("UNVERIFIED sequence metadata — fail-closed".into());
    } else if !stale.is_empty() {
        reasons.push("stale sequence".into());
    }
    if !blocked.is_empty() {
        reasons.push("blocked step without XDR".into());
    }
    if !simulation_safe {
        reasons.push("simulation unsafe".into());
    }
    if !bound {
        reasons.push("plan not reserved".into());
    }
    let ok = reasons.is_empty();
    GateVerdict {
        ok,
        label: if ok {
            "READY FOR HUMAN SIGNING"
        } else {
            "DRAFT — DO NOT SIGN"
        },
        reasons,
        stale_steps: stale,
        unverified_steps: unverified,
        blocked_steps: blocked,
        bound,
        payouts: payouts.len(),
    }
}
