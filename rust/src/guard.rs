//! Duplicate Guard — anti-duplicate reservation (SettleBack engine 4).
//!
//! Design rules, carried from the 23 Dec 2026 reviews by construction:
//! * HARD identity = sender account + stable per-payment idempotency key,
//!   compared exactly. Same key + same sender blocks across batches and
//!   retries; same key from another sender is a different payment.
//! * Attribute similarity (destination|asset|amount|memo) is NOT identity:
//!   legitimate recurring payouts collide on it. Without a key, a similar
//!   prior payout is a WARNING requiring explicit operator confirmation,
//!   never a hard block.
//! * Every reservation returns a unique reservation id; settle/release take
//!   ONLY that id. Lookup by fingerprint is forbidden.
//! * A settled record can never be released and never expires — it is
//!   permanent proof of payment. A reserved record is a lease: after its
//!   TTL it stops blocking and is lazily released.
//! * This in-memory kernel store is the decision core; multi-host
//!   deployments put the same semantics behind a shared transactional
//!   database whose UNIQUE(sender, idempotency_key) is the race arbiter
//!   (JS stores carried from SettleBack).

use crate::{fnv1a, normalize_asset, parse_stroops};
use std::collections::HashMap;

pub const DEFAULT_TTL_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Payout {
    pub sender: String,
    pub destination: String,
    pub asset: String,
    pub amount: String,
    pub memo: String,
    pub idempotency_key: Option<String>,
}

impl Payout {
    /// Similarity fingerprint only — never a hard identity on its own.
    pub fn fingerprint(&self) -> String {
        let amount = parse_stroops(&self.amount)
            .map(|s| s.to_string())
            .unwrap_or_else(|| self.amount.clone());
        fnv1a(&[
            &self.destination,
            normalize_asset(&self.asset),
            &amount,
            &self.memo,
        ])
    }
    fn matches(&self, other: &Payout) -> bool {
        // Exact identity, fail-closed: no empty-sender wildcard (an
        // empty sender matched every sender), no keyless reservation
        // binding a keyed payout, and malformed amounts never match
        // (None == None used to bind two invalid payouts).
        let amount = parse_stroops(&self.amount);
        self.sender == other.sender
            && !self.sender.is_empty()
            && self.destination == other.destination
            && !self.destination.is_empty()
            && normalize_asset(&self.asset) == normalize_asset(&other.asset)
            && amount.is_some_and(|a| a > 0)
            && amount == parse_stroops(&other.amount)
            && self.memo == other.memo
            && self.idempotency_key == other.idempotency_key
    }

    /// Malformed payouts are never reservable, checkable as allowed,
    /// or bindable at the gate.
    pub fn is_well_formed(&self) -> bool {
        let clean = |s: &str| {
            !s.is_empty()
                && s.len() <= 128
                && !s.chars().any(|c| c.is_whitespace() || c.is_control())
        };
        clean(&self.sender)
            && clean(&self.destination)
            && clean(&self.asset)
            && parse_stroops(&self.amount).is_some_and(|a| a > 0 && a <= i64::MAX as i128)
            && self
                .idempotency_key
                .as_deref()
                .is_none_or(|k| !k.is_empty() && k.len() <= 256)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Reserved,
    Settled,
}

#[derive(Debug, Clone)]
pub struct Record {
    pub reservation_id: String,
    pub status: Status,
    pub reserved_by: String,
    pub reserved_at_ms: i64,
    pub expires_at_ms: Option<i64>,
    pub confirmed_similar: bool,
    pub hash: Option<String>,
    pub payout: Payout,
}

impl Record {
    fn expired(&self, now_ms: i64) -> bool {
        self.status == Status::Reserved && self.expires_at_ms.map(|e| e <= now_ms).unwrap_or(false)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Check {
    Allowed,
    /// Hard block: same sender + idempotency key already reserved/settled.
    Blocked {
        detail: String,
    },
    /// Similar prior payout without a key: operator must confirm.
    NeedsConfirmation {
        similar: usize,
        detail: String,
    },
}

#[derive(Debug, Clone)]
pub struct ReserveOutcome {
    pub reserved: bool,
    pub reservation_id: Option<String>,
    pub check: Check,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettleOutcome {
    Settled,
    AlreadySettled,
    Unknown,
    /// Malformed settlement assertion (e.g. empty hash): nothing settled.
    Rejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReleaseOutcome {
    Released,
    /// Settled records are permanent; release is refused.
    Settled,
    Unknown,
}

#[derive(Default)]
pub struct DuplicateGuard {
    by_id: HashMap<String, Record>,
    counter: u64,
}

impl DuplicateGuard {
    pub fn new() -> Self {
        Self::default()
    }

    fn purge_expired(&mut self, now_ms: i64) {
        self.by_id.retain(|_, r| !r.expired(now_ms));
    }

    fn hard_conflict(&self, payout: &Payout) -> Option<&Record> {
        let key = payout.idempotency_key.as_ref()?;
        self.by_id.values().find(|r| {
            r.payout.sender == payout.sender && r.payout.idempotency_key.as_ref() == Some(key)
        })
    }

    pub fn check(&mut self, payout: &Payout, now_ms: i64) -> Check {
        if !payout.is_well_formed() || now_ms < 0 {
            return Check::Blocked {
                detail: "Malformed payout (empty identity, non-positive/unparsable amount,                          empty idempotency key or negative clock); refusing fail-closed."
                    .into(),
            };
        }
        self.purge_expired(now_ms);
        if payout.idempotency_key.is_some() {
            return match self.hard_conflict(payout) {
                None => Check::Allowed,
                Some(r) => Check::Blocked {
                    detail: match r.status {
                        Status::Settled => format!(
                            "Already settled (tx {}) under this idempotency key; sending again would double-pay.",
                            r.hash.as_deref().unwrap_or("?")
                        ),
                        Status::Reserved => format!(
                            "Already reserved by {} under this idempotency key; a second send would risk double-pay.",
                            r.reserved_by
                        ),
                    },
                },
            };
        }
        let fp = payout.fingerprint();
        let similar = self
            .by_id
            .values()
            .filter(|r| {
                r.payout.fingerprint() == fp
                    && (payout.sender.is_empty()
                        || r.payout.sender.is_empty()
                        || r.payout.sender == payout.sender)
            })
            .count();
        if similar == 0 {
            Check::Allowed
        } else {
            Check::NeedsConfirmation {
                similar,
                detail: format!(
                    "No idempotency key: {similar} similar prior payout(s) (same destination/asset/amount/memo) exist. \
                     This may be a legitimate recurring payout or a duplicate — operator confirmation required; not hard-blocked."
                ),
            }
        }
    }

    pub fn reserve(
        &mut self,
        payout: Payout,
        reserved_by: &str,
        confirm_similar: bool,
        ttl_ms: Option<i64>,
        now_ms: i64,
    ) -> ReserveOutcome {
        if reserved_by.is_empty() || ttl_ms.is_some_and(|t| t <= 0) {
            // A non-positive TTL would expire the lease instantly and
            // silently re-allow duplicates: fail closed instead.
            return ReserveOutcome {
                reserved: false,
                reservation_id: None,
                check: Check::Blocked {
                    detail: "Reservation requires an operator id and a positive TTL.".into(),
                },
            };
        }
        let check = self.check(&payout, now_ms);
        let confirmed_similar = matches!(check, Check::NeedsConfirmation { .. });
        match &check {
            Check::Blocked { .. } => {
                return ReserveOutcome {
                    reserved: false,
                    reservation_id: None,
                    check,
                }
            }
            Check::NeedsConfirmation { .. } if !confirm_similar => {
                return ReserveOutcome {
                    reserved: false,
                    reservation_id: None,
                    check,
                }
            }
            _ => {}
        }
        let Some(next_counter) = self.counter.checked_add(1) else {
            return ReserveOutcome {
                reserved: false,
                reservation_id: None,
                check: Check::Blocked {
                    detail: "Reservation counter exhausted; refusing to reuse ids.".into(),
                },
            };
        };
        self.counter = next_counter;
        let reservation_id = format!(
            "rsv-{}-{}",
            self.counter,
            fnv1a(&[
                &payout.sender,
                payout.idempotency_key.as_deref().unwrap_or(""),
                &self.counter.to_string()
            ])
        );
        let record = Record {
            reservation_id: reservation_id.clone(),
            status: Status::Reserved,
            reserved_by: reserved_by.into(),
            reserved_at_ms: now_ms,
            expires_at_ms: ttl_ms.map(|t| now_ms.saturating_add(t)),
            confirmed_similar,
            hash: None,
            payout,
        };
        self.by_id.insert(reservation_id.clone(), record);
        ReserveOutcome {
            reserved: true,
            reservation_id: Some(reservation_id),
            check,
        }
    }

    pub fn get(&self, reservation_id: &str) -> Option<&Record> {
        self.by_id.get(reservation_id)
    }

    /// UNSAFE / TEST-ONLY: settles on a bare hash assertion with no
    /// ledger verification. Never expose as a production settlement
    /// API; production settlement is `mark_settled_verified`.
    pub fn mark_settled_unverified_test_only(
        &mut self,
        reservation_id: &str,
        hash: &str,
    ) -> SettleOutcome {
        if hash.is_empty() {
            return SettleOutcome::Rejected;
        }
        match self.by_id.get_mut(reservation_id) {
            None => SettleOutcome::Unknown,
            Some(r) if r.status == Status::Settled && r.hash.as_deref() != Some(hash) => {
                SettleOutcome::Rejected
            }
            Some(r) if r.status == Status::Settled => SettleOutcome::AlreadySettled,
            Some(r) => {
                r.status = Status::Settled;
                r.hash = Some(hash.into());
                r.expires_at_ms = None; // settled never expires
                SettleOutcome::Settled
            }
        }
    }

    /// Settle ONLY with ledger proof (audit 24 Dec 2026): the supplied
    /// transaction must be successful on-chain and contain exactly one
    /// payment operation matching this reservation's payout, or the
    /// bound operation index must match. A bare hash assertion is not
    /// settlement proof. Duplicate settlement with the same proven
    /// hash is idempotent; conflicting evidence is rejected.
    pub fn mark_settled_verified(
        &mut self,
        reservation_id: &str,
        tx: &crate::settlement::LedgerTransaction,
    ) -> Result<SettleOutcome, crate::settlement::SettlementProof> {
        let Some(record) = self.by_id.get(reservation_id) else {
            return Ok(SettleOutcome::Unknown);
        };
        let already = record.status == Status::Settled;
        let stored_hash = record.hash.clone();
        match crate::settlement::verify_settlement(&record.payout, tx) {
            crate::settlement::SettlementProof::Proven { hash, .. } => {
                if already {
                    if stored_hash.as_deref() == Some(hash.as_str()) {
                        Ok(SettleOutcome::AlreadySettled)
                    } else {
                        Err(crate::settlement::SettlementProof::HashMismatch {
                            expected: stored_hash.unwrap_or_default(),
                            actual: hash,
                        })
                    }
                } else {
                    Ok(self.mark_settled_unverified_test_only(reservation_id, &hash))
                }
            }
            proof => Err(proof),
        }
    }

    pub fn release(&mut self, reservation_id: &str) -> ReleaseOutcome {
        match self.by_id.get(reservation_id) {
            None => ReleaseOutcome::Unknown,
            Some(r) if r.status == Status::Settled => ReleaseOutcome::Settled,
            Some(_) => {
                self.by_id.remove(reservation_id);
                ReleaseOutcome::Released
            }
        }
    }

    /// Release every reservation a failed final gate just made, so a DRAFT
    /// plan never locks its payouts. Settled records are untouched.
    pub fn release_plan(&mut self, reservation_ids: &[String]) -> usize {
        reservation_ids
            .iter()
            .filter(|id| self.release(id) == ReleaseOutcome::Released)
            .count()
    }

    /// True when `reservation_id` holds exactly this payout in Reserved
    /// status — the binding the final gate requires.
    pub fn holds(&self, reservation_id: &str, payout: &Payout) -> bool {
        self.by_id
            .get(reservation_id)
            .map(|r| r.status == Status::Reserved && r.payout.matches(payout))
            .unwrap_or(false)
    }

    /// Expiry-aware binding the final gate requires: a reservation
    /// whose lease has expired no longer holds the payout, even if
    /// no `check` call has purged it yet (stale authorization).
    pub fn holds_at(&self, reservation_id: &str, payout: &Payout, now_ms: i64) -> bool {
        now_ms >= 0
            && self
                .by_id
                .get(reservation_id)
                .map(|r| {
                    r.status == Status::Reserved && !r.expired(now_ms) && r.payout.matches(payout)
                })
                .unwrap_or(false)
    }
}
