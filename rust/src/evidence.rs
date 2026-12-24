//! Independent evidence verifier: exported, hash-chained payment
//! receipts verified with no database and no trust in the exporter.
//!
//! Two export formats are accepted, both defined here (the JS layer is
//! transport only; this kernel is authoritative):
//!
//! * JSON bundle:
//!   `{"format":"stellar-aegis/evidence-bundle/v1","network":<passphrase>,
//!     "exportedAtMs":<int>,"receiptCount":<int>,"headDigest":<hex>,
//!     "receipts":[{"seq":0,"prevDigest":<hex>,"chainDigest":<hex>,
//!     "receipt":{...camelCase receipt fields...}}, ...]}`
//! * JSONL text: first line is a header object with
//!   `"format":"stellar-aegis/evidence-jsonl/v1"` plus the same
//!   network/exportedAtMs/receiptCount/headDigest fields, then one
//!   chained entry object per line.
//!
//! Chain rule: `prevDigest` of entry 0 is the genesis digest bound to
//! the network passphrase; `chainDigest[i]` is SHA-256 over
//! length-prefixed (domain, network, seq, prevDigest, receipt
//! integrity digest). Verification therefore rejects modified receipts
//! (integrity digest), missing/reordered/duplicate entries (seq +
//! prev linkage + head), invalid hashes (format + recomputation),
//! wrong network (passphrase + chain binding), replayed receipts,
//! one ledger operation proving two payments, one sender+idempotency
//! key bound to two payments, and inconsistent per-payment status
//! transitions (identity fields immutable, terminal states final).
//!
//! Honest limit: a hash chain detects tampering relative to the
//! sealed receipt digests and the bundle head. An attacker who
//! rewrites *every* receipt and recomputes the whole chain can only
//! be caught against an externally anchored head/count — pass
//! `expected_head` / `expected_count` (CLI `--expect-head`) whenever
//! the head was published through a separate channel.
//!
//! The JSON parser is hand-rolled (zero-dependency kernel) and
//! fail-closed: duplicate keys, unknown fields, non-integer numbers,
//! trailing garbage, excessive depth/size and malformed escapes are
//! all rejected, never guessed.

use crate::receipt::{sha256_hex, PaymentReceipt, ReceiptStatus};
use crate::{normalize_asset, parse_stroops};
use std::collections::{HashMap, HashSet};

pub const EVIDENCE_BUNDLE_FORMAT: &str = "stellar-aegis/evidence-bundle/v1";
pub const EVIDENCE_JSONL_FORMAT: &str = "stellar-aegis/evidence-jsonl/v1";
pub const MAINNET_PASSPHRASE: &str = "Public Global Stellar Network ; September 2015";
pub const TESTNET_PASSPHRASE: &str = "Test SDF Network ; September 2015";

const MAX_INPUT_BYTES: usize = 16 * 1024 * 1024;
const MAX_RECEIPTS: usize = 100_000;
const MAX_DEPTH: usize = 32;
const MAX_STRING_BYTES: usize = 1024 * 1024;

/// Resolve a CLI network name to its passphrase. Unknown names are
/// taken as a literal passphrase (custom networks), never defaulted.
pub fn network_passphrase(name: &str) -> &str {
    match name {
        "mainnet" | "public" => MAINNET_PASSPHRASE,
        "testnet" => TESTNET_PASSPHRASE,
        other => other,
    }
}

#[derive(Debug, Clone)]
pub struct VerifyOptions {
    /// Exact network passphrase the evidence must be bound to.
    pub expected_network: String,
    /// Externally anchored chain head, when available.
    pub expected_head: Option<String>,
    /// Externally anchored receipt count, when available.
    pub expected_count: Option<usize>,
}

impl Default for VerifyOptions {
    fn default() -> Self {
        Self {
            expected_network: MAINNET_PASSPHRASE.into(),
            expected_head: None,
            expected_count: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvidenceSummary {
    pub receipts: usize,
    pub payments: usize,
    pub verified: usize,
    pub network: String,
    pub exported_at_ms: i64,
    pub head_digest: String,
}

fn digest_parts(parts: &[&str]) -> String {
    let mut buf = Vec::new();
    for part in parts {
        buf.extend_from_slice(&(part.len() as u64).to_be_bytes());
        buf.extend_from_slice(part.as_bytes());
    }
    sha256_hex(&buf)
}

/// Genesis link of the chain, bound to the network so a testnet chain
/// can never be replayed as mainnet evidence.
pub fn genesis_digest(network: &str) -> String {
    digest_parts(&["stellar-aegis/evidence-chain/v1/genesis", network])
}

pub fn chain_digest(network: &str, seq: usize, prev_digest: &str, receipt_digest: &str) -> String {
    digest_parts(&[
        "stellar-aegis/evidence-chain/v1/entry",
        network,
        &seq.to_string(),
        prev_digest,
        receipt_digest,
    ])
}

fn is_hex64(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

// ---------------------------------------------------------------------
// Strict JSON parser (integers only: evidence numbers are counts,
// sequences, ledgers and millisecond timestamps; amounts are strings).
// ---------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum Json {
    Null,
    Bool(bool),
    Int(i64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
        }
    }

    fn err(&self, msg: &str) -> String {
        format!("malformed evidence JSON at byte {}: {msg}", self.pos)
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len()
            && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\n' | b'\r')
        {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn expect(&mut self, b: u8) -> Result<(), String> {
        self.skip_ws();
        if self.peek() == Some(b) {
            self.pos += 1;
            Ok(())
        } else {
            Err(self.err(&format!("expected '{}'", b as char)))
        }
    }

    fn literal(&mut self, lit: &str, value: Json) -> Result<Json, String> {
        if self.bytes[self.pos..].starts_with(lit.as_bytes()) {
            self.pos += lit.len();
            Ok(value)
        } else {
            Err(self.err("invalid literal"))
        }
    }

    fn value(&mut self, depth: usize) -> Result<Json, String> {
        if depth > MAX_DEPTH {
            return Err(self.err("nesting too deep"));
        }
        self.skip_ws();
        match self.peek() {
            Some(b'{') => self.object(depth),
            Some(b'[') => self.array(depth),
            Some(b'"') => Ok(Json::Str(self.string()?)),
            Some(b't') => self.literal("true", Json::Bool(true)),
            Some(b'f') => self.literal("false", Json::Bool(false)),
            Some(b'n') => self.literal("null", Json::Null),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err(self.err("unexpected character")),
        }
    }

    fn object(&mut self, depth: usize) -> Result<Json, String> {
        self.expect(b'{')?;
        let mut fields: Vec<(String, Json)> = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Json::Obj(fields));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(self.err("object key must be a string"));
            }
            let key = self.string()?;
            if fields.iter().any(|(k, _)| *k == key) {
                return Err(self.err(&format!("duplicate key {key:?}")));
            }
            self.expect(b':')?;
            let val = self.value(depth + 1)?;
            fields.push((key, val));
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(Json::Obj(fields));
                }
                _ => return Err(self.err("expected ',' or '}' in object")),
            }
        }
    }

    fn array(&mut self, depth: usize) -> Result<Json, String> {
        self.expect(b'[')?;
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Json::Arr(items));
        }
        loop {
            items.push(self.value(depth + 1)?);
            if items.len() > MAX_RECEIPTS {
                return Err(self.err("array too large"));
            }
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Json::Arr(items));
                }
                _ => return Err(self.err("expected ',' or ']' in array")),
            }
        }
    }

    fn hex4(&mut self) -> Result<u32, String> {
        let mut v: u32 = 0;
        for _ in 0..4 {
            let b = self
                .peek()
                .ok_or_else(|| self.err("truncated \\u escape"))?;
            let digit = (b as char)
                .to_digit(16)
                .ok_or_else(|| self.err("bad \\u escape"))?;
            v = v * 16 + digit;
            self.pos += 1;
        }
        Ok(v)
    }

    fn string(&mut self) -> Result<String, String> {
        self.expect(b'"')?;
        let mut out = String::new();
        loop {
            let b = self.peek().ok_or_else(|| self.err("unterminated string"))?;
            match b {
                b'"' => {
                    self.pos += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.pos += 1;
                    let esc = self.peek().ok_or_else(|| self.err("unterminated escape"))?;
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let hi = self.hex4()?;
                            if (0xd800..0xdc00).contains(&hi) {
                                // High surrogate must pair with a low one.
                                if self.peek() == Some(b'\\') {
                                    self.pos += 1;
                                    if self.peek() == Some(b'u') {
                                        self.pos += 1;
                                        let lo = self.hex4()?;
                                        if !(0xdc00..0xe000).contains(&lo) {
                                            return Err(self.err("unpaired surrogate"));
                                        }
                                        let cp = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
                                        out.push(
                                            char::from_u32(cp)
                                                .ok_or_else(|| self.err("bad code point"))?,
                                        );
                                    } else {
                                        return Err(self.err("unpaired surrogate"));
                                    }
                                } else {
                                    return Err(self.err("unpaired surrogate"));
                                }
                            } else if (0xdc00..0xe000).contains(&hi) {
                                return Err(self.err("unpaired surrogate"));
                            } else {
                                out.push(
                                    char::from_u32(hi).ok_or_else(|| self.err("bad code point"))?,
                                );
                            }
                        }
                        _ => return Err(self.err("invalid escape")),
                    }
                }
                0x00..=0x1f => return Err(self.err("raw control character in string")),
                _ => {
                    // Copy one UTF-8 scalar; input is &str so bytes are
                    // valid UTF-8, but never split a scalar.
                    let rest = std::str::from_utf8(&self.bytes[self.pos..])
                        .map_err(|_| self.err("invalid UTF-8"))?;
                    let ch = rest
                        .chars()
                        .next()
                        .ok_or_else(|| self.err("truncated string"))?;
                    out.push(ch);
                    self.pos += ch.len_utf8();
                }
            }
            if out.len() > MAX_STRING_BYTES {
                return Err(self.err("string too large"));
            }
        }
    }

    fn number(&mut self) -> Result<Json, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(self.err("invalid number")),
        }
        if matches!(self.peek(), Some(b'.' | b'e' | b'E')) {
            return Err(self
                .err("non-integer numbers are not valid evidence (amounts are decimal strings)"));
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| self.err("invalid number"))?;
        text.parse::<i64>()
            .map(Json::Int)
            .map_err(|_| self.err("integer out of range"))
    }

    fn finish(&mut self) -> Result<(), String> {
        self.skip_ws();
        if self.pos != self.bytes.len() {
            return Err(self.err("trailing data after JSON value"));
        }
        Ok(())
    }
}

fn parse_json(input: &str) -> Result<Json, String> {
    let mut parser = Parser::new(input);
    let value = parser.value(0)?;
    parser.finish()?;
    Ok(value)
}

// ---------------------------------------------------------------------
// Schema extraction: strict field sets, strict types.
// ---------------------------------------------------------------------

fn as_obj<'a>(value: &'a Json, what: &str) -> Result<&'a [(String, Json)], String> {
    match value {
        Json::Obj(fields) => Ok(fields),
        _ => Err(format!("{what} must be a JSON object")),
    }
}

fn check_fields(fields: &[(String, Json)], allowed: &[&str], what: &str) -> Result<(), String> {
    for (key, _) in fields {
        if !allowed.contains(&key.as_str()) {
            return Err(format!(
                "{what}: unknown field {key:?} (fail-closed schema)"
            ));
        }
    }
    Ok(())
}

fn get<'a>(fields: &'a [(String, Json)], key: &str) -> Option<&'a Json> {
    fields.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn req_str(fields: &[(String, Json)], key: &str, what: &str) -> Result<String, String> {
    match get(fields, key) {
        Some(Json::Str(s)) => Ok(s.clone()),
        Some(_) => Err(format!("{what}.{key} must be a string")),
        None => Err(format!("{what}.{key} is missing")),
    }
}

fn opt_str(fields: &[(String, Json)], key: &str, what: &str) -> Result<Option<String>, String> {
    match get(fields, key) {
        None | Some(Json::Null) => Ok(None),
        Some(Json::Str(s)) => Ok(Some(s.clone())),
        Some(_) => Err(format!("{what}.{key} must be a string or null")),
    }
}

fn req_int(fields: &[(String, Json)], key: &str, what: &str) -> Result<i64, String> {
    match get(fields, key) {
        Some(Json::Int(n)) => Ok(*n),
        Some(_) => Err(format!("{what}.{key} must be an integer")),
        None => Err(format!("{what}.{key} is missing")),
    }
}

fn opt_int(fields: &[(String, Json)], key: &str, what: &str) -> Result<Option<i64>, String> {
    match get(fields, key) {
        None | Some(Json::Null) => Ok(None),
        Some(Json::Int(n)) => Ok(Some(*n)),
        Some(_) => Err(format!("{what}.{key} must be an integer or null")),
    }
}

fn parse_receipt(value: &Json) -> Result<PaymentReceipt, String> {
    let what = "receipt";
    let fields = as_obj(value, what)?;
    check_fields(
        fields,
        &[
            "paymentId",
            "sender",
            "destination",
            "asset",
            "amount",
            "memo",
            "idempotencyKey",
            "preflightVerdict",
            "finalGateResult",
            "status",
            "transactionHash",
            "operationIndex",
            "ledger",
            "ledgerVerificationResult",
            "recoveryActions",
            "reconciliationResult",
            "issuedAtMs",
            "evidenceFetchedAtMs",
            "evidenceFreshnessMs",
            "integrityDigest",
        ],
        what,
    )?;
    let status = match req_str(fields, "status", what)?.as_str() {
        "PROPOSED" => ReceiptStatus::Proposed,
        "EXECUTED" => ReceiptStatus::Executed,
        "VERIFIED" => ReceiptStatus::Verified,
        "FAILED" => ReceiptStatus::Failed,
        "UNKNOWN" => ReceiptStatus::Unknown,
        other => return Err(format!("receipt.status {other:?} is not a known status")),
    };
    let operation_index = match opt_int(fields, "operationIndex", what)? {
        None => None,
        Some(n) if (0..100).contains(&n) => Some(n as usize),
        Some(n) => {
            return Err(format!(
                "receipt.operationIndex {n} out of range (a Stellar transaction has at most 100 operations)"
            ))
        }
    };
    let recovery_actions = match get(fields, "recoveryActions") {
        None => Vec::new(),
        Some(Json::Arr(items)) => {
            if items.len() > 1000 {
                return Err("receipt.recoveryActions too large".into());
            }
            let mut actions = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    Json::Str(s) => actions.push(s.clone()),
                    _ => return Err("receipt.recoveryActions must be strings".into()),
                }
            }
            actions
        }
        Some(_) => return Err("receipt.recoveryActions must be an array".into()),
    };
    Ok(PaymentReceipt {
        payment_id: req_str(fields, "paymentId", what)?,
        sender: req_str(fields, "sender", what)?,
        destination: req_str(fields, "destination", what)?,
        asset: req_str(fields, "asset", what)?,
        amount: req_str(fields, "amount", what)?,
        memo: opt_str(fields, "memo", what)?.unwrap_or_default(),
        idempotency_key: opt_str(fields, "idempotencyKey", what)?,
        preflight_verdict: req_str(fields, "preflightVerdict", what)?,
        final_gate_result: req_str(fields, "finalGateResult", what)?,
        status,
        transaction_hash: opt_str(fields, "transactionHash", what)?,
        operation_index,
        ledger: opt_int(fields, "ledger", what)?,
        ledger_verification_result: req_str(fields, "ledgerVerificationResult", what)?,
        recovery_actions,
        reconciliation_result: req_str(fields, "reconciliationResult", what)?,
        issued_at_ms: req_int(fields, "issuedAtMs", what)?,
        evidence_fetched_at_ms: req_int(fields, "evidenceFetchedAtMs", what)?,
        evidence_freshness_ms: req_int(fields, "evidenceFreshnessMs", what)?,
        integrity_digest: req_str(fields, "integrityDigest", what)?,
    })
}

struct Entry {
    seq: i64,
    prev_digest: String,
    chain_digest: String,
    receipt: PaymentReceipt,
}

fn parse_entry(value: &Json, network: &str) -> Result<Entry, String> {
    let what = "entry";
    let fields = as_obj(value, what)?;
    check_fields(
        fields,
        &["seq", "prevDigest", "chainDigest", "network", "receipt"],
        what,
    )?;
    if let Some(entry_network) = opt_str(fields, "network", what)? {
        if entry_network != network {
            return Err(format!(
                "entry network {entry_network:?} does not match bundle network {network:?} (wrong network)"
            ));
        }
    }
    let receipt_value = get(fields, "receipt").ok_or("entry.receipt is missing")?;
    Ok(Entry {
        seq: req_int(fields, "seq", what)?,
        prev_digest: req_str(fields, "prevDigest", what)?,
        chain_digest: req_str(fields, "chainDigest", what)?,
        receipt: parse_receipt(receipt_value)?,
    })
}

fn transition_allowed(from: ReceiptStatus, to: ReceiptStatus) -> bool {
    use ReceiptStatus::*;
    matches!(
        (from, to),
        (Proposed, Executed)
            | (Proposed, Verified)
            | (Proposed, Failed)
            | (Proposed, Unknown)
            | (Unknown, Executed)
            | (Unknown, Verified)
            | (Unknown, Failed)
            | (Executed, Verified)
            | (Executed, Failed)
    )
}

/// Cross-receipt consistency for one payment's receipt sequence.
fn check_transition(prev: &PaymentReceipt, next: &PaymentReceipt) -> Result<(), String> {
    if !transition_allowed(prev.status, next.status) {
        return Err(format!(
            "inconsistent transition for payment {}: {} -> {} is not allowed \
             (duplicate, reordered or post-terminal receipt)",
            next.payment_id,
            prev.status.as_str(),
            next.status.as_str()
        ));
    }
    let identity_same = prev.sender == next.sender
        && prev.destination == next.destination
        && normalize_asset(&prev.asset) == normalize_asset(&next.asset)
        && parse_stroops(&prev.amount) == parse_stroops(&next.amount)
        && prev.memo == next.memo
        && prev.idempotency_key == next.idempotency_key;
    if !identity_same {
        return Err(format!(
            "payment {} identity changed between receipts (sender/destination/asset/amount/memo/idempotency key are immutable)",
            next.payment_id
        ));
    }
    // Evidence bindings, once present, are immutable.
    if prev.transaction_hash.is_some() && prev.transaction_hash != next.transaction_hash {
        return Err(format!(
            "payment {} transaction hash changed between receipts",
            next.payment_id
        ));
    }
    if prev.operation_index.is_some() && prev.operation_index != next.operation_index {
        return Err(format!(
            "payment {} operation index changed between receipts",
            next.payment_id
        ));
    }
    if prev.ledger.is_some() && prev.ledger != next.ledger {
        return Err(format!(
            "payment {} ledger changed between receipts",
            next.payment_id
        ));
    }
    // Recovery actions are append-only history.
    if next.recovery_actions.len() < prev.recovery_actions.len()
        || next.recovery_actions[..prev.recovery_actions.len()] != prev.recovery_actions[..]
    {
        return Err(format!(
            "payment {} recovery actions were rewritten (append-only)",
            next.payment_id
        ));
    }
    Ok(())
}

fn verify_entries(
    network: &str,
    exported_at_ms: i64,
    declared_count: i64,
    declared_head: &str,
    entries: Vec<Entry>,
    options: &VerifyOptions,
) -> Result<EvidenceSummary, String> {
    if network != options.expected_network {
        return Err(format!(
            "wrong network: evidence is bound to {network:?}, expected {:?}",
            options.expected_network
        ));
    }
    if entries.is_empty() {
        return Err("evidence contains no receipts (missing evidence)".into());
    }
    if entries.len() > MAX_RECEIPTS {
        return Err("evidence contains too many receipts".into());
    }
    if declared_count < 0 || declared_count as usize != entries.len() {
        return Err(format!(
            "receiptCount {declared_count} does not match {} entries present (missing or extra receipts)",
            entries.len()
        ));
    }
    if let Some(expected) = options.expected_count {
        if expected != entries.len() {
            return Err(format!(
                "receipt count {} does not match externally anchored count {expected}",
                entries.len()
            ));
        }
    }
    if exported_at_ms < 0 {
        return Err("exportedAtMs must be non-negative".into());
    }
    if !is_hex64(declared_head) {
        return Err("headDigest is not a 64-char lowercase hex SHA-256 digest".into());
    }

    let mut prev_digest = genesis_digest(network);
    let mut seen_digests: HashSet<&str> = HashSet::new();
    let mut last_by_payment: HashMap<&str, &PaymentReceipt> = HashMap::new();
    let mut payment_by_operation: HashMap<(&str, usize), &str> = HashMap::new();
    let mut payment_by_idempotency: HashMap<(&str, &str), &str> = HashMap::new();
    let mut last_issued_at_ms: Option<i64> = None;
    let mut verified = 0usize;

    for (index, entry) in entries.iter().enumerate() {
        if entry.seq != index as i64 {
            return Err(format!(
                "entry at position {index} has seq {} (missing, duplicate or reordered receipt)",
                entry.seq
            ));
        }
        if !is_hex64(&entry.prev_digest) || !is_hex64(&entry.chain_digest) {
            return Err(format!(
                "entry {index} chain digests must be 64-char lowercase hex"
            ));
        }
        if entry.prev_digest != prev_digest {
            return Err(format!(
                "hash-chain break at entry {index}: prevDigest does not match the previous chainDigest (missing, reordered or modified receipt)"
            ));
        }
        let receipt = &entry.receipt;
        // Per-receipt consistency + integrity (modified receipt fails here).
        receipt
            .verify()
            .map_err(|e| format!("entry {index} receipt rejected: {e}"))?;
        if let Some(hash) = &receipt.transaction_hash {
            if !is_hex64(hash) {
                return Err(format!(
                    "entry {index} transactionHash is not a 64-char lowercase hex Stellar transaction hash"
                ));
            }
        }
        for (label, value) in [
            ("paymentId", &receipt.payment_id),
            ("sender", &receipt.sender),
            ("destination", &receipt.destination),
        ] {
            if value.len() > 128 || value.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err(format!("entry {index} {label} is malformed"));
            }
        }
        let expected_chain = chain_digest(network, index, &prev_digest, &receipt.integrity_digest);
        if entry.chain_digest != expected_chain {
            return Err(format!(
                "hash-chain digest mismatch at entry {index} (modified or reordered receipt)"
            ));
        }
        if !seen_digests.insert(receipt.integrity_digest.as_str()) {
            return Err(format!(
                "duplicate receipt at entry {index}: exact replay of an earlier receipt"
            ));
        }
        if let Some(last) = last_issued_at_ms {
            if receipt.issued_at_ms < last {
                return Err(format!(
                    "entry {index} issuedAtMs goes backwards (reordered receipts)"
                ));
            }
        }
        last_issued_at_ms = Some(receipt.issued_at_ms);
        if receipt.issued_at_ms > exported_at_ms {
            return Err(format!(
                "entry {index} was issued after the bundle export time (inconsistent timestamps)"
            ));
        }
        if let (Some(hash), Some(op)) = (&receipt.transaction_hash, receipt.operation_index) {
            match payment_by_operation.get(&(hash.as_str(), op)) {
                Some(owner) if *owner != receipt.payment_id => return Err(
                    "duplicate settlement evidence: one ledger operation cannot prove two payments"
                        .into(),
                ),
                _ => {
                    payment_by_operation.insert((hash.as_str(), op), receipt.payment_id.as_str());
                }
            }
        }
        if let Some(key) = &receipt.idempotency_key {
            match payment_by_idempotency.get(&(receipt.sender.as_str(), key.as_str())) {
                Some(owner) if *owner != receipt.payment_id => {
                    return Err(
                        "idempotency conflict: one sender+idempotency key is bound to two payments"
                            .into(),
                    )
                }
                _ => {
                    payment_by_idempotency.insert(
                        (receipt.sender.as_str(), key.as_str()),
                        receipt.payment_id.as_str(),
                    );
                }
            }
        }
        if let Some(prev) = last_by_payment.get(receipt.payment_id.as_str()) {
            check_transition(prev, receipt)?;
        }
        last_by_payment.insert(receipt.payment_id.as_str(), receipt);
        if receipt.status == ReceiptStatus::Verified {
            verified += 1;
        }
        prev_digest = entry.chain_digest.clone();
    }

    if declared_head != prev_digest {
        return Err(
            "headDigest does not match the recomputed chain head (missing, extra or modified receipts)"
                .into(),
        );
    }
    if let Some(expected) = &options.expected_head {
        if !is_hex64(expected) {
            return Err("expected head anchor is not a 64-char lowercase hex digest".into());
        }
        if *expected != prev_digest {
            return Err(
                "chain head does not match the externally anchored head (evidence was rewritten)"
                    .into(),
            );
        }
    }
    Ok(EvidenceSummary {
        receipts: entries.len(),
        payments: last_by_payment.len(),
        verified,
        network: network.to_string(),
        exported_at_ms,
        head_digest: prev_digest,
    })
}

/// Verify exported evidence (JSON bundle or JSONL text) with no
/// database access. Any inconsistency is an error; there is no
/// partial-credit verdict.
pub fn verify_evidence(input: &str, options: &VerifyOptions) -> Result<EvidenceSummary, String> {
    if input.len() > MAX_INPUT_BYTES {
        return Err("evidence input too large".into());
    }
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("evidence input is empty".into());
    }
    // JSONL detection: the first line alone is a header object naming
    // the JSONL format. A pretty-printed bundle's first line is not a
    // complete object, so it falls through to bundle parsing.
    if let Some(first_line) = trimmed.lines().next() {
        if let Ok(Json::Obj(fields)) = parse_json(first_line.trim()) {
            if get(&fields, "format") == Some(&Json::Str(EVIDENCE_JSONL_FORMAT.into())) {
                return verify_jsonl(trimmed, options);
            }
        }
    }
    let value = parse_json(trimmed)?;
    let fields = as_obj(&value, "evidence bundle")?;
    check_fields(
        fields,
        &[
            "format",
            "network",
            "exportedAtMs",
            "receiptCount",
            "headDigest",
            "receipts",
        ],
        "evidence bundle",
    )?;
    let format = req_str(fields, "format", "evidence bundle")?;
    if format != EVIDENCE_BUNDLE_FORMAT {
        return Err(format!(
            "unknown evidence format {format:?}; expected {EVIDENCE_BUNDLE_FORMAT:?} or JSONL {EVIDENCE_JSONL_FORMAT:?} (unchained receipts cannot be verified)"
        ));
    }
    let network = req_str(fields, "network", "evidence bundle")?;
    let entries = match get(fields, "receipts") {
        Some(Json::Arr(items)) => items
            .iter()
            .map(|item| parse_entry(item, &network))
            .collect::<Result<Vec<_>, _>>()?,
        Some(_) => return Err("evidence bundle.receipts must be an array".into()),
        None => return Err("evidence bundle.receipts is missing".into()),
    };
    verify_entries(
        &network,
        req_int(fields, "exportedAtMs", "evidence bundle")?,
        req_int(fields, "receiptCount", "evidence bundle")?,
        &req_str(fields, "headDigest", "evidence bundle")?,
        entries,
        options,
    )
}

fn verify_jsonl(input: &str, options: &VerifyOptions) -> Result<EvidenceSummary, String> {
    let mut lines = input.lines();
    let header_line = lines.next().ok_or("evidence JSONL is empty")?;
    let header = parse_json(header_line.trim())?;
    let fields = as_obj(&header, "evidence JSONL header")?;
    check_fields(
        fields,
        &[
            "format",
            "network",
            "exportedAtMs",
            "receiptCount",
            "headDigest",
        ],
        "evidence JSONL header",
    )?;
    let network = req_str(fields, "network", "evidence JSONL header")?;
    let mut entries = Vec::new();
    for (index, line) in lines.enumerate() {
        let line = line.trim();
        if line.is_empty() {
            return Err(format!(
                "evidence JSONL line {} is blank (missing receipt?)",
                index + 2
            ));
        }
        let value =
            parse_json(line).map_err(|e| format!("evidence JSONL line {}: {e}", index + 2))?;
        entries.push(parse_entry(&value, &network)?);
        if entries.len() > MAX_RECEIPTS {
            return Err("evidence contains too many receipts".into());
        }
    }
    verify_entries(
        &network,
        req_int(fields, "exportedAtMs", "evidence JSONL header")?,
        req_int(fields, "receiptCount", "evidence JSONL header")?,
        &req_str(fields, "headDigest", "evidence JSONL header")?,
        entries,
        options,
    )
}

// ---------------------------------------------------------------------
// Export builders (producers and tests). A bundle that would not
// verify is never emitted: building runs the verifier first.
// ---------------------------------------------------------------------

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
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

fn opt_json_str(value: &Option<String>) -> String {
    value
        .as_deref()
        .map(json_escape)
        .unwrap_or_else(|| "null".into())
}

fn receipt_json(r: &PaymentReceipt) -> String {
    let actions: Vec<String> = r.recovery_actions.iter().map(|a| json_escape(a)).collect();
    format!(
        "{{\"paymentId\":{},\"sender\":{},\"destination\":{},\"asset\":{},\"amount\":{},\"memo\":{},\"idempotencyKey\":{},\"preflightVerdict\":{},\"finalGateResult\":{},\"status\":{},\"transactionHash\":{},\"operationIndex\":{},\"ledger\":{},\"ledgerVerificationResult\":{},\"recoveryActions\":[{}],\"reconciliationResult\":{},\"issuedAtMs\":{},\"evidenceFetchedAtMs\":{},\"evidenceFreshnessMs\":{},\"integrityDigest\":{}}}",
        json_escape(&r.payment_id),
        json_escape(&r.sender),
        json_escape(&r.destination),
        json_escape(&r.asset),
        json_escape(&r.amount),
        json_escape(&r.memo),
        opt_json_str(&r.idempotency_key),
        json_escape(&r.preflight_verdict),
        json_escape(&r.final_gate_result),
        json_escape(r.status.as_str()),
        opt_json_str(&r.transaction_hash),
        r.operation_index.map(|n| n.to_string()).unwrap_or_else(|| "null".into()),
        r.ledger.map(|n| n.to_string()).unwrap_or_else(|| "null".into()),
        json_escape(&r.ledger_verification_result),
        actions.join(","),
        json_escape(&r.reconciliation_result),
        r.issued_at_ms,
        r.evidence_fetched_at_ms,
        r.evidence_freshness_ms,
        json_escape(&r.integrity_digest),
    )
}

fn chained_entries(
    receipts: &[PaymentReceipt],
    network: &str,
) -> Result<(Vec<String>, String), String> {
    if receipts.is_empty() {
        return Err("cannot export empty evidence".into());
    }
    let mut prev = genesis_digest(network);
    let mut entries = Vec::with_capacity(receipts.len());
    for (seq, receipt) in receipts.iter().enumerate() {
        receipt.verify()?;
        let chain = chain_digest(network, seq, &prev, &receipt.integrity_digest);
        entries.push(format!(
            "{{\"seq\":{seq},\"prevDigest\":{},\"chainDigest\":{},\"receipt\":{}}}",
            json_escape(&prev),
            json_escape(&chain),
            receipt_json(receipt),
        ));
        prev = chain;
    }
    Ok((entries, prev))
}

/// Build a JSON evidence bundle. Fails rather than emitting evidence
/// that its own verifier would reject.
pub fn build_evidence_bundle(
    receipts: &[PaymentReceipt],
    network: &str,
    exported_at_ms: i64,
) -> Result<String, String> {
    let (entries, head) = chained_entries(receipts, network)?;
    let bundle = format!(
        "{{\"format\":{},\"network\":{},\"exportedAtMs\":{exported_at_ms},\"receiptCount\":{},\"headDigest\":{},\"receipts\":[{}]}}",
        json_escape(EVIDENCE_BUNDLE_FORMAT),
        json_escape(network),
        receipts.len(),
        json_escape(&head),
        entries.join(","),
    );
    verify_evidence(
        &bundle,
        &VerifyOptions {
            expected_network: network.to_string(),
            ..VerifyOptions::default()
        },
    )?;
    Ok(bundle)
}

/// Build JSONL evidence text (header line + one chained entry/line).
pub fn build_evidence_jsonl(
    receipts: &[PaymentReceipt],
    network: &str,
    exported_at_ms: i64,
) -> Result<String, String> {
    let (entries, head) = chained_entries(receipts, network)?;
    let mut out = format!(
        "{{\"format\":{},\"network\":{},\"exportedAtMs\":{exported_at_ms},\"receiptCount\":{},\"headDigest\":{}}}\n",
        json_escape(EVIDENCE_JSONL_FORMAT),
        json_escape(network),
        receipts.len(),
        json_escape(&head),
    );
    for entry in entries {
        out.push_str(&entry);
        out.push('\n');
    }
    verify_evidence(
        &out,
        &VerifyOptions {
            expected_network: network.to_string(),
            ..VerifyOptions::default()
        },
    )?;
    Ok(out)
}
