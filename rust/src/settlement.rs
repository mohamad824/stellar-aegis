//! Settlement proof from the ledger (audit 24 Dec 2026).
//!
//! `mark_settled_unverified_test_only(id, hash)` alone is an operator assertion, not proof.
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
    Proven {
        hash: String,
        ledger: i64,
        operation_index: usize,
    },
    /// Transaction exists but failed on-chain: proves non-settlement.
    FailedOnChain { hash: String, ledger: i64 },
    /// No matching payment operation: unproven, manual review.
    NoMatchingOperation { hash: String },
    /// More than one matching operation and no operation index was
    /// bound: ambiguous evidence proves nothing until the exact
    /// operation is identified.
    Ambiguous { hash: String, matches: usize },
    /// Evidence transaction hash differs from the expected hash.
    HashMismatch { expected: String, actual: String },
}

fn operation_matches(payout: &Payout, tx: &LedgerTransaction, op: &LedgerOperation) -> bool {
    let want_amount = parse_stroops(&payout.amount);
    op.op_type == "payment"
        && !payout.sender.is_empty()
        && op.destination.as_deref() == Some(payout.destination.as_str())
        && op.asset.as_deref().map(normalize_asset) == Some(normalize_asset(&payout.asset))
        && op.amount.as_deref().and_then(parse_stroops) == want_amount
        && want_amount.is_some_and(|amount| amount > 0)
        && match &op.source {
            Some(src) => src == &payout.sender,
            None => tx.source == payout.sender,
        }
        && tx.memo == payout.memo
}

/// Verify settlement binding the EXACT operation index. Use this when a
/// batch legitimately contains identical payments: the index, not
/// similarity, identifies which operation proves this reservation.
pub fn verify_settlement_at(
    payout: &Payout,
    tx: &LedgerTransaction,
    operation_index: usize,
) -> SettlementProof {
    if !tx.successful {
        return SettlementProof::FailedOnChain {
            hash: tx.hash.clone(),
            ledger: tx.ledger,
        };
    }
    match tx.operations.get(operation_index) {
        Some(op) if operation_matches(payout, tx, op) => SettlementProof::Proven {
            hash: tx.hash.clone(),
            ledger: tx.ledger,
            operation_index,
        },
        _ => SettlementProof::NoMatchingOperation {
            hash: tx.hash.clone(),
        },
    }
}

/// Verify settlement without a bound operation index: exactly one
/// matching operation must exist. Zero proves nothing; more than one
/// is ambiguous and proves nothing until an index is bound.
pub fn verify_settlement(payout: &Payout, tx: &LedgerTransaction) -> SettlementProof {
    if !tx.successful {
        return SettlementProof::FailedOnChain {
            hash: tx.hash.clone(),
            ledger: tx.ledger,
        };
    }
    let matches: Vec<usize> = tx
        .operations
        .iter()
        .enumerate()
        .filter(|(_, op)| operation_matches(payout, tx, op))
        .map(|(index, _)| index)
        .collect();
    match matches.as_slice() {
        [operation_index] => SettlementProof::Proven {
            hash: tx.hash.clone(),
            ledger: tx.ledger,
            operation_index: *operation_index,
        },
        [] => SettlementProof::NoMatchingOperation {
            hash: tx.hash.clone(),
        },
        many => SettlementProof::Ambiguous {
            hash: tx.hash.clone(),
            matches: many.len(),
        },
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
    PartiallyProven {
        proven: usize,
        total: usize,
    },
    Proven {
        proven: usize,
    },
}

pub fn recovery_outcome(entries: &[EvidenceEntry], expected_total: usize) -> RecoveryOutcome {
    // One ledger operation can prove only one payout: duplicate entries
    // citing the same hash+operation index count once. Missing entries
    // (expected_total > entries.len()) can never yield Proven.
    let mut seen = std::collections::HashSet::new();
    let proven = entries
        .iter()
        .filter_map(|e| match &e.proof {
            SettlementProof::Proven {
                hash,
                operation_index,
                ..
            } if !hash.is_empty() => Some((hash.clone(), *operation_index)),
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
