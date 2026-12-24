//! TOP5 assurance types: strong newtypes, exhaustive risk verdict (incl.
//! UNVERIFIED), lifecycle transitions and hash-chain canonicalization.
//! Interface contract: docs/RUST-JS-CONTRACT.md. JS mirror: src/assurance.mjs
//! + src/chain.mjs. Parity vectors are shared constants in both suites.
//!
//! Rust and JS must never disagree on authorization-relevant decisions.
use crate::receipt::sha256_hex;
use std::collections::BTreeMap;

/// Checked stroops amount (1 XLM = 10^7). Construction is the only way in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Stroops(i128);
impl Stroops {
    pub fn new(v: i128) -> Option<Self> {
        if v > 0 {
            Some(Self(v))
        } else {
            None
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        Self::new(crate::parse_stroops(s)?)
    }
    pub fn get(self) -> i128 {
        self.0
    }
    pub fn checked_add(self, o: Self) -> Option<Self> {
        Self::new(self.0.checked_add(o.0)?)
    }
}

/// G... account id shape (StrKey checksum verified in JS transport layer;
/// kernel rejects secret/muxed/contract shapes fail-closed).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AccountId(String);
impl AccountId {
    pub fn parse(s: &str) -> Option<Self> {
        let ok = s.len() == 56
            && s.starts_with('G')
            && s.bytes()
                .all(|b| b.is_ascii_uppercase() || (b'2'..=b'7').contains(&b));
        ok.then(|| Self(s.to_string()))
    }
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct IdempotencyKey(String);
impl IdempotencyKey {
    pub fn parse(s: &str) -> Option<Self> {
        (!s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control))
            .then(|| Self(s.to_string()))
    }
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Exhaustive assurance verdict. UNVERIFIED is distinct from GO: missing or
/// stale evidence can never authorize signing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RiskVerdict {
    Go,
    Risky,
    WillFail,
    Unverified,
}
impl RiskVerdict {
    pub fn label(self) -> &'static str {
        match self {
            Self::Go => "GO",
            Self::Risky => "RISKY",
            Self::WillFail => "WILL_FAIL",
            Self::Unverified => "UNVERIFIED",
        }
    }
    pub fn may_sign(self) -> bool {
        matches!(self, Self::Go)
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FindingSeverity {
    Fail,
    Risky,
    Unverified,
    Info,
}
/// Same precedence as JS validateAssurance: fail > unverified > risky > GO.
pub fn aggregate_risk(severities: &[FindingSeverity]) -> RiskVerdict {
    if severities.contains(&FindingSeverity::Fail) {
        RiskVerdict::WillFail
    } else if severities.contains(&FindingSeverity::Unverified) {
        RiskVerdict::Unverified
    } else if severities.contains(&FindingSeverity::Risky) {
        RiskVerdict::Risky
    } else {
        RiskVerdict::Go
    }
}

/// Lifecycle states; transitions mirror JS LIFECYCLE_TRANSITIONS exactly.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LifecycleState {
    Draft,
    Validated,
    Reserved,
    ReadyToSign,
    SignedByOperator,
    Submitted,
    Pending,
    Settled,
    Failed,
    Unknown,
    Recovery,
    Expired,
    Released,
}
impl LifecycleState {
    pub fn label(self) -> &'static str {
        match self {
            Self::Draft => "DRAFT",
            Self::Validated => "VALIDATED",
            Self::Reserved => "RESERVED",
            Self::ReadyToSign => "READY_TO_SIGN",
            Self::SignedByOperator => "SIGNED_BY_OPERATOR",
            Self::Submitted => "SUBMITTED",
            Self::Pending => "PENDING",
            Self::Settled => "SETTLED",
            Self::Failed => "FAILED",
            Self::Unknown => "UNKNOWN",
            Self::Recovery => "RECOVERY",
            Self::Expired => "EXPIRED",
            Self::Released => "RELEASED",
        }
    }
    pub fn can_transition(self, to: Self) -> bool {
        use LifecycleState::*;
        matches!(
            (self, to),
            (Draft, Validated)
                | (Draft, Expired)
                | (Validated, Reserved)
                | (Validated, Expired)
                | (Validated, Draft)
                | (Reserved, ReadyToSign)
                | (Reserved, Released)
                | (Reserved, Expired)
                | (ReadyToSign, SignedByOperator)
                | (ReadyToSign, Released)
                | (ReadyToSign, Expired)
                | (SignedByOperator, Submitted)
                | (SignedByOperator, Expired)
                | (Submitted, Pending)
                | (Submitted, Settled)
                | (Submitted, Failed)
                | (Submitted, Unknown)
                | (Pending, Settled)
                | (Pending, Failed)
                | (Pending, Unknown)
                | (Pending, Expired)
                | (Unknown, Settled)
                | (Unknown, Failed)
                | (Unknown, Recovery)
                | (Failed, Recovery)
                | (Recovery, Validated)
                | (Recovery, Expired)
                | (Expired, Recovery)
        )
    }
    pub const ALL: [Self; 13] = [
        Self::Draft,
        Self::Validated,
        Self::Reserved,
        Self::ReadyToSign,
        Self::SignedByOperator,
        Self::Submitted,
        Self::Pending,
        Self::Settled,
        Self::Failed,
        Self::Unknown,
        Self::Recovery,
        Self::Expired,
        Self::Released,
    ];
}

/// Minimal JSON value for canonical chain hashing (parity with JS
/// canonicalJson: sorted keys, no whitespace).
#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Int(i64),
    Str(String),
    Arr(Vec<Json>),
    Obj(BTreeMap<String, Json>),
}
pub fn canonical_json(v: &Json) -> String {
    match v {
        Json::Null => "null".into(),
        Json::Bool(b) => b.to_string(),
        Json::Int(i) => i.to_string(),
        Json::Str(s) => json_escape(s),
        Json::Arr(a) => format!(
            "[{}]",
            a.iter().map(canonical_json).collect::<Vec<_>>().join(",")
        ),
        Json::Obj(o) => format!(
            "{{{}}}",
            o.iter()
                .map(|(k, v)| format!("{}:{}", json_escape(k), canonical_json(v)))
                .collect::<Vec<_>>()
                .join(",")
        ),
    }
}
fn json_escape(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
/// Chain entry hash identical to JS chainEntryHash.
pub fn chain_entry_hash(
    index: i64,
    prev_hash: &str,
    entry_type: &str,
    payload: &Json,
    at_ms: i64,
    expires_at_ms: Option<i64>,
) -> String {
    let mut o = BTreeMap::new();
    o.insert("index".into(), Json::Int(index));
    o.insert("prevHash".into(), Json::Str(prev_hash.into()));
    o.insert("type".into(), Json::Str(entry_type.into()));
    o.insert("payload".into(), payload.clone());
    o.insert("atMs".into(), Json::Int(at_ms));
    o.insert(
        "expiresAtMs".into(),
        expires_at_ms.map(Json::Int).unwrap_or(Json::Null),
    );
    sha256_hex(format!("stellar-aegis/chain/v1\n{}", canonical_json(&Json::Obj(o))).as_bytes())
}
pub const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";
