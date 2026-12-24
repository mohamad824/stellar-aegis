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
    /// Evidence itself is malformed (empty hash, non-positive
    /// ledger, mismatched inner/outer binding): proves nothing.
    Malformed { detail: String },
    /// This ledger operation already settled a different
    /// reservation: one operation settles at most one reservation.
    EvidenceReused {
        hash: String,
        operation_index: usize,
    },
}

fn operation_matches(payout: &Payout, tx: &LedgerTransaction, op: &LedgerOperation) -> bool {
    let want_amount = parse_stroops(&payout.amount);
    op.op_type == "payment"
        && payout.is_well_formed()
        && !tx.hash.is_empty()
        && tx.ledger > 0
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
                ledger,
                operation_index,
            } if !hash.is_empty() && *ledger > 0 => Some((hash.clone(), *operation_index)),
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

/// Fee-bump settlement evidence: the outer envelope that landed on
/// the ledger and the inner transaction whose operations pay out.
/// Horizon reports operations under the inner transaction; the
/// receipt binds the outer hash + inner operation index, and both
/// hashes are recorded so neither can be swapped after the fact.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeeBumpLedgerEvidence {
    pub outer_hash: String,
    pub outer_successful: bool,
    pub inner_hash: String,
    /// Inner transaction as read from the ledger; its `hash` must
    /// equal `inner_hash` and its operations are the payout ops.
    pub inner: LedgerTransaction,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeeBumpProof {
    pub outer_hash: String,
    pub inner_hash: String,
    pub ledger: i64,
    pub operation_index: usize,
}

/// Verify settlement through a fee-bump envelope. Fail-closed:
/// outer failure proves the inner was not included by this envelope
/// (never settle, never fresh-reissue — re-bump the same inner);
/// inner failure is `txFeeBumpInnerFailed` (sequence consumed,
/// diagnose inner ops); hash binding mismatches are malformed
/// evidence. Only outer+inner success with exactly one matching
/// inner payment operation proves settlement.
pub fn verify_fee_bump_settlement(
    payout: &Payout,
    evidence: &FeeBumpLedgerEvidence,
) -> Result<FeeBumpProof, SettlementProof> {
    if evidence.outer_hash.is_empty()
        || evidence.inner_hash.is_empty()
        || evidence.outer_hash == evidence.inner_hash
        || evidence.inner.hash != evidence.inner_hash
    {
        return Err(SettlementProof::Malformed {
            detail: "fee-bump evidence needs distinct outer/inner hashes and an inner                      transaction bound to the inner hash"
                .into(),
        });
    }
    if !evidence.outer_successful {
        return Err(SettlementProof::FailedOnChain {
            hash: evidence.outer_hash.clone(),
            ledger: evidence.inner.ledger,
        });
    }
    match verify_settlement(payout, &evidence.inner) {
        SettlementProof::Proven {
            ledger,
            operation_index,
            ..
        } => Ok(FeeBumpProof {
            outer_hash: evidence.outer_hash.clone(),
            inner_hash: evidence.inner_hash.clone(),
            ledger,
            operation_index,
        }),
        proof => Err(proof),
    }
}

/// Structured ledger evidence for production settlement (Fase 2):
/// the transaction plus the context a bare transaction cannot carry
/// — which network it was read from, when it was fetched, whether
/// the operation list is proven complete, and the memo type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LedgerEvidence {
    pub tx: LedgerTransaction,
    /// "public" or "testnet".
    pub network: String,
    pub fetched_at_ms: i64,
    pub operations_complete: bool,
    /// Horizon memo_type: "text", "none", "hash", "id", "return".
    pub memo_type: String,
    pub expected_hash: Option<String>,
    pub operation_index: Option<usize>,
}

pub const MAX_EVIDENCE_AGE_MS: i64 = 10 * 60 * 1000;

/// Validate evidence context (network/hash/freshness/completeness/
/// memo type) before operation matching. Any failure is Malformed
/// or HashMismatch — never Proven.
pub fn validate_evidence_context(
    payout: &Payout,
    evidence: &LedgerEvidence,
    bound_network: Option<&str>,
    now_ms: i64,
) -> Result<(), SettlementProof> {
    let malformed = |detail: &str| SettlementProof::Malformed {
        detail: detail.into(),
    };
    let hash = evidence.tx.hash.to_lowercase();
    if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(malformed("evidence hash must be 64 hex characters"));
    }
    if let Some(expected) = &evidence.expected_hash {
        if expected.to_lowercase() != hash {
            return Err(SettlementProof::HashMismatch {
                expected: expected.clone(),
                actual: evidence.tx.hash.clone(),
            });
        }
    }
    if evidence.network != "public" && evidence.network != "testnet" {
        return Err(malformed("evidence network must be public or testnet"));
    }
    if let Some(bound) = bound_network {
        if bound != evidence.network {
            return Err(malformed(
                "evidence network differs from reservation binding",
            ));
        }
    }
    if !evidence.operations_complete {
        return Err(malformed(
            "operation list not proven complete; partial evidence never settles",
        ));
    }
    if evidence.fetched_at_ms > now_ms + 60_000
        || now_ms - evidence.fetched_at_ms > MAX_EVIDENCE_AGE_MS
    {
        return Err(malformed(
            "evidence is stale or from the future; re-fetch before settling",
        ));
    }
    let memo_ok = if payout.memo.is_empty() {
        evidence.memo_type == "none" && evidence.tx.memo.is_empty()
    } else {
        evidence.memo_type == "text" && evidence.tx.memo == payout.memo
    };
    if !memo_ok {
        return Err(malformed(
            "evidence memo or memo type does not match reservation",
        ));
    }
    Ok(())
}
