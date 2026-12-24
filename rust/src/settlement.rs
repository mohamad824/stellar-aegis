//! Settlement proof from the ledger (audit 24 Dec 2026).
//!
//! `mark_settled(id, hash)` alone is an operator assertion, not proof.
//! A payout is proven settled only when a SUCCESSFUL ledger transaction
//! contains a payment operation matching sender, destination, asset and
//! amount exactly. Failed transactions, missing operations and amount
//! mismatches prove nothing and must never settle a reservation.

use crate::guard::Payout;
use crate::{normalize_asset, parse_stroops};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LedgerOperation {
    pub op_type: String,
    pub source: Option<String>,
    pub destination: Option<String>,
    pub asset: Option<String>,
    pub amount: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LedgerTransaction {
    pub hash: String,
    pub successful: bool,
    pub ledger: i64,
    pub source: String,
    pub memo: String,
    pub operations: Vec<LedgerOperation>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SettlementProof {
    /// Successful ledger tx with an exactly matching payment operation.
    Proven { hash: String, ledger: i64, operation_index: usize },
    /// Transaction exists but failed on-chain: proves non-settlement.
    FailedOnChain { hash: String, ledger: i64 },
    /// No matching payment operation: unproven, manual review.
    NoMatchingOperation { hash: String },
}

pub fn verify_settlement(payout: &Payout, tx: &LedgerTransaction) -> SettlementProof {
    if !tx.successful {
        return SettlementProof::FailedOnChain { hash: tx.hash.clone(), ledger: tx.ledger };
    }
    let want_amount = parse_stroops(&payout.amount);
    let matched = tx.operations.iter().position(|op| {
        op.op_type == "payment"
            && op.destination.as_deref() == Some(payout.destination.as_str())
            && op.asset.as_deref().map(normalize_asset)
                == Some(normalize_asset(&payout.asset))
            && op.amount.as_deref().and_then(parse_stroops) == want_amount
            && want_amount.is_some()
            && match &op.source {
                Some(src) => src == &payout.sender,
                None => tx.source == payout.sender,
            }
            && (payout.memo.is_empty() || tx.memo == payout.memo)
    });
    if let Some(operation_index) = matched {
        SettlementProof::Proven { hash: tx.hash.clone(), ledger: tx.ledger, operation_index }
    } else {
        SettlementProof::NoMatchingOperation { hash: tx.hash.clone() }
    }
}

/// Unified evidence receipt (Critical Fix 4, Zul 24 Dec 2026): binds the
/// tx hash AND the exact operation that proves settlement. A recovery
/// plan existing proves nothing — outcome is Proven only with ledger
/// evidence for every payout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvidenceEntry {
    pub destination: String,
    pub asset: String,
    pub amount: String,
    pub proof: SettlementProof,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecoveryOutcome {
    /// Plan created, no ledger proof yet: NOT a successful recovery.
    PlannedNotProven,
    PartiallyProven { proven: usize, total: usize },
    Proven { proven: usize },
}

pub fn recovery_outcome(entries: &[EvidenceEntry], expected_total: usize) -> RecoveryOutcome {
    // One ledger operation can prove only one payout: duplicate entries
    // citing the same hash+operation index count once. Missing entries
    // (expected_total > entries.len()) can never yield Proven.
    let mut seen = std::collections::HashSet::new();
    let proven = entries
        .iter()
        .filter_map(|e| match &e.proof {
            SettlementProof::Proven { hash, operation_index, .. }
                if !hash.is_empty() =>
            {
                Some((hash.clone(), *operation_index))
            }
            _ => None,
        })
        .filter(|identity| seen.insert(identity.clone()))
        .count();
    let total = expected_total.max(entries.len());
    if proven == 0 || total == 0 {
        RecoveryOutcome::PlannedNotProven
    } else if proven < total {
        RecoveryOutcome::PartiallyProven { proven, total }
    } else {
        RecoveryOutcome::Proven { proven }
    }
}

pub fn evidence_entry(payout: &Payout, tx: &LedgerTransaction) -> EvidenceEntry {
    EvidenceEntry {
        destination: payout.destination.clone(),
        asset: payout.asset.clone(),
        amount: payout.amount.clone(),
        proof: verify_settlement(payout, tx),
    }
}
