//! Aegis Verify payment receipts: deterministic canonical serialization,
//! SHA-256 integrity, replay detection and cross-record consistency.
//!
//! The Rust core has zero mandatory external dependencies, so SHA-256 is
//! implemented here directly (FIPS 180-4) rather than pulled from a crate.
//! A receipt distinguishes PROPOSED / EXECUTED / VERIFIED / FAILED /
//! UNKNOWN: a proposed action is never represented as completed, and
//! VERIFIED requires ledger evidence bound to a transaction hash and an
//! operation index.

use crate::parse_stroops;
use std::collections::{HashMap, HashSet};

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/// SHA-256 (FIPS 180-4) hex digest.
pub fn sha256_hex(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, val) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(val);
        }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReceiptStatus {
    Proposed,
    Executed,
    Verified,
    Failed,
    Unknown,
}

impl ReceiptStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Proposed => "PROPOSED",
            Self::Executed => "EXECUTED",
            Self::Verified => "VERIFIED",
            Self::Failed => "FAILED",
            Self::Unknown => "UNKNOWN",
        }
    }
}

/// One payment receipt binding every assurance stage. All fields are part
/// of the canonical serialization except `integrity_digest` itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaymentReceipt {
    pub payment_id: String,
    pub sender: String,
    pub destination: String,
    pub asset: String,
    pub amount: String,
    pub memo: String,
    pub idempotency_key: Option<String>,
    pub preflight_verdict: String,
    pub final_gate_result: String,
    pub status: ReceiptStatus,
    pub transaction_hash: Option<String>,
    pub operation_index: Option<usize>,
    pub ledger: Option<i64>,
    pub ledger_verification_result: String,
    pub recovery_actions: Vec<String>,
    pub reconciliation_result: String,
    pub issued_at_ms: i64,
    pub evidence_fetched_at_ms: i64,
    pub evidence_freshness_ms: i64,
    pub integrity_digest: String,
}

fn push_field(out: &mut Vec<u8>, value: &str) {
    out.extend_from_slice(&(value.len() as u64).to_be_bytes());
    out.extend_from_slice(value.as_bytes());
}

impl PaymentReceipt {
    /// Deterministic canonical serialization: fixed field order, every
    /// field length-prefixed so no field boundary can be forged by
    /// embedding separators in a value.
    pub fn canonical_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        push_field(&mut out, "stellar-aegis/payment-receipt/v1");
        for value in [
            self.payment_id.as_str(),
            &self.sender,
            &self.destination,
            &self.asset,
            &self.amount,
            &self.memo,
            self.idempotency_key.as_deref().unwrap_or(""),
            &self.preflight_verdict,
            &self.final_gate_result,
            self.status.as_str(),
            self.transaction_hash.as_deref().unwrap_or(""),
            &self
                .operation_index
                .map(|i| i.to_string())
                .unwrap_or_default(),
            &self.ledger.map(|l| l.to_string()).unwrap_or_default(),
            &self.ledger_verification_result,
        ] {
            push_field(&mut out, value);
        }
        push_field(&mut out, &self.recovery_actions.len().to_string());
        for action in &self.recovery_actions {
            push_field(&mut out, action);
        }
        for value in [
            self.reconciliation_result.as_str(),
            &self.issued_at_ms.to_string(),
            &self.evidence_fetched_at_ms.to_string(),
            &self.evidence_freshness_ms.to_string(),
        ] {
            push_field(&mut out, value);
        }
        out
    }

    pub fn compute_digest(&self) -> String {
        sha256_hex(&self.canonical_bytes())
    }

    /// Seal the receipt with its integrity digest.
    pub fn seal(&mut self) {
        self.integrity_digest = self.compute_digest();
    }

    /// Cross-record consistency + integrity. Any inconsistency, stale
    /// evidence claim or tampered field is rejected.
    pub fn verify(&self) -> Result<(), String> {
        if self.payment_id.is_empty()
            || self.sender.is_empty()
            || self.destination.is_empty()
            || self.asset.is_empty()
        {
            return Err("receipt identity fields must be non-empty".into());
        }
        if parse_stroops(&self.amount).is_none_or(|a| a <= 0) {
            return Err("receipt amount must be a positive Stellar amount".into());
        }
        // Empty-but-present optional fields canonicalize identically
        // to absent ones; reject them so two different receipts can
        // never share a digest. Verdict/gate vocabularies are closed:
        // a garbage verdict string is not a passed preflight.
        if self.idempotency_key.as_deref() == Some("")
            || self.transaction_hash.as_deref() == Some("")
        {
            return Err("receipt optional identity fields must be absent or non-empty".into());
        }
        if !matches!(
            self.preflight_verdict.as_str(),
            "GO" | "RISKY" | "WILL FAIL"
        ) {
            return Err("receipt preflight verdict is not a known verdict".into());
        }
        if !matches!(
            self.final_gate_result.as_str(),
            "READY FOR HUMAN SIGNING" | "DRAFT — DO NOT SIGN"
        ) {
            return Err("receipt final gate result is not a known gate label".into());
        }
        if self.operation_index.is_some_and(|i| i >= 100) {
            return Err("receipt operation index out of range (max 100 operations)".into());
        }
        if self.ledger.is_some_and(|l| l <= 0) {
            return Err("receipt ledger must be positive when present".into());
        }
        if self.issued_at_ms < 0
            || self.evidence_fetched_at_ms < 0
            || self.evidence_freshness_ms < 0
            || self.evidence_fetched_at_ms > self.issued_at_ms
            || self.issued_at_ms as i128 - self.evidence_fetched_at_ms as i128
                > self.evidence_freshness_ms as i128
        {
            return Err("receipt evidence is stale or timestamps are inconsistent".into());
        }
        match self.status {
            ReceiptStatus::Verified => {
                if self.transaction_hash.as_deref().is_none_or(str::is_empty)
                    || self.operation_index.is_none()
                    || self.ledger.is_none_or(|l| l <= 0)
                    || self.ledger_verification_result != "proven"
                    || self.final_gate_result != "READY FOR HUMAN SIGNING"
                    || self.preflight_verdict == "WILL FAIL"
                {
                    return Err(
                        "VERIFIED receipt requires hash, operation index, ledger, proven \
                         ledger verification and a passed final gate"
                            .into(),
                    );
                }
            }
            ReceiptStatus::Executed => {
                if self.transaction_hash.as_deref().is_none_or(str::is_empty)
                    || self.operation_index.is_none()
                {
                    return Err(
                        "EXECUTED receipt requires a transaction hash and operation index                          (an unbound hash cannot be replay-checked)"
                            .into(),
                    );
                }
                if self.ledger_verification_result == "proven" {
                    return Err(
                        "EXECUTED with proven ledger evidence must be VERIFIED, not EXECUTED"
                            .into(),
                    );
                }
            }
            ReceiptStatus::Proposed => {
                if self.ledger_verification_result == "proven"
                    || self.transaction_hash.is_some()
                    || self.ledger.is_some()
                {
                    return Err(
                        "a proposed action must never claim a transaction, ledger or proven settlement"
                            .into(),
                    );
                }
            }
            ReceiptStatus::Unknown => {
                if self.ledger_verification_result == "proven" {
                    return Err("an unknown action must never claim proven settlement".into());
                }
            }
            ReceiptStatus::Failed => {
                if self.ledger_verification_result == "proven" {
                    return Err("FAILED receipt cannot claim proven settlement".into());
                }
            }
        }
        if self.integrity_digest.len() != 64
            || !self
                .integrity_digest
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            || self.integrity_digest != self.compute_digest()
        {
            return Err("receipt integrity digest mismatch (tampered or unsealed)".into());
        }
        Ok(())
    }
}

/// Independent receipt verification: consistency + integrity, and when an
/// expected digest is supplied (e.g. published earlier) exact equality.
pub fn verify_receipt(
    receipt: &PaymentReceipt,
    expected_digest: Option<&str>,
) -> Result<(), String> {
    receipt.verify()?;
    if let Some(expected) = expected_digest {
        if expected != receipt.integrity_digest {
            return Err("receipt digest does not match the expected published digest".into());
        }
    }
    Ok(())
}

/// Replay detection across receipts: the same digest twice is a replay,
/// the same payment id with different content is a conflict, and the
/// same ledger operation cannot prove two different payments.
#[derive(Debug, Default)]
pub struct ReplayRegistry {
    digests: HashSet<String>,
    by_payment: HashMap<String, String>,
    by_operation: HashMap<(String, usize), String>,
    by_idempotency: HashMap<(String, String), String>,
}

impl ReplayRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&mut self, receipt: &PaymentReceipt) -> Result<(), String> {
        receipt.verify()?;
        if self.digests.contains(&receipt.integrity_digest) {
            return Err("replay: this exact receipt was already registered".into());
        }
        if let Some(existing) = self.by_payment.get(&receipt.payment_id) {
            if existing != &receipt.integrity_digest {
                return Err(
                    "conflicting evidence: payment id already bound to a different receipt".into(),
                );
            }
        }
        if let (Some(hash), Some(index)) = (&receipt.transaction_hash, receipt.operation_index) {
            let key = (hash.clone(), index);
            if let Some(existing) = self.by_operation.get(&key) {
                if existing != &receipt.payment_id {
                    return Err(
                        "duplicate settlement evidence: one ledger operation cannot prove \
                         two payments"
                            .into(),
                    );
                }
            }
            self.by_operation.insert(key, receipt.payment_id.clone());
        }
        if let Some(key) = &receipt.idempotency_key {
            let identity = (receipt.sender.clone(), key.clone());
            if let Some(existing) = self.by_idempotency.get(&identity) {
                if existing != &receipt.payment_id {
                    return Err(
                        "idempotency conflict: one sender+idempotency key cannot prove two payments"
                            .into(),
                    );
                }
            }
            self.by_idempotency
                .insert(identity, receipt.payment_id.clone());
        }
        self.digests.insert(receipt.integrity_digest.clone());
        self.by_payment
            .insert(receipt.payment_id.clone(), receipt.integrity_digest.clone());
        Ok(())
    }
}
