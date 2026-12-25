//! Stellar Praesidium decision kernel — Rust main engine.
//!
//! **Secure Every Payment. Recover Every Failure.**
//!
//! This crate is the decision kernel of Stellar Praesidium, ported from the
//! Gatecheck + SettleBack JavaScript engines (24 Dec 2026, Zul confirmed
//! Rust). It owns every safety decision:
//!
//! * preflight verdict aggregation GO / RISKY / WILL FAIL,
//! * anti-duplicate reservation (Duplicate Guard),
//! * the final gate before signing (`verify_before_signing`),
//! * failure diagnosis classification and the recovery decision,
//! * staged recovery repair verification (plan != proof),
//! * Aegis Verify receipts (canonical serialization, SHA-256 integrity,
//!   replay detection),
//! * fee-bump replace-by-fee pricing,
//! * explicit submission states (NOT_SUBMITTED/SUBMITTED/PENDING/
//!   CONFIRMED/FAILED/UNKNOWN; uncertain is never confirmed).
//!
//! The Rust core has zero mandatory external dependencies; PostgreSQL
//! is an optional feature (`postgres`) with additional dependencies.
//!
//! The JavaScript layer remains the Horizon/XDR transport (live reads,
//! unsigned XDR construction via the official Stellar JS SDK); it must not
//! re-decide what this kernel decides. No custody, no keys, no signing, no
//! execution anywhere in this crate: outputs are verdicts, reservations and
//! unsigned-action decisions for a human signer outside Aegis.

pub mod assurance;
pub mod diagnosis;
pub mod evidence;
pub mod fee_bump;
pub mod gate;
pub mod guard;
#[cfg(feature = "postgres")]
pub mod pg_store;
pub mod receipt;
pub mod recovery;
pub mod settlement;
pub mod submission;
pub mod verdict;

pub const TAGLINE: &str = "Secure Every Payment. Recover Every Failure.";
pub const STAGES: [&str; 10] = [
    "preflight",
    "verdict",
    "repair",
    "reserve",
    "final_gate",
    "monitor",
    "diagnose",
    "recover",
    "reconcile",
    "receipt",
];

/// FNV-1a 64-bit — deterministic fingerprinting for similarity keys.
/// Not a security hash; hard identity is the (sender, idempotency key)
/// pair itself, compared exactly, never the fingerprint alone.
pub(crate) fn fnv1a(parts: &[&str]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for part in parts {
        for b in part.bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
        h ^= 0xff;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

/// Normalize an asset label: native XLM is one asset however it is spelled.
pub fn normalize_asset(asset: &str) -> &str {
    if asset == "native" {
        "XLM"
    } else {
        asset
    }
}

/// Format stroops as a Stellar decimal amount with 7 places.
pub fn format_stroops(stroops: i128) -> String {
    let sign = if stroops < 0 { "-" } else { "" };
    let a = stroops.unsigned_abs();
    format!("{sign}{}.{:07}", a / 10_000_000, a % 10_000_000)
}

/// Parse a Stellar decimal amount into stroops. Rejects >7 decimals,
/// non-numeric input and overflow — amounts are never guessed.
pub fn parse_stroops(amount: &str) -> Option<i128> {
    let (neg, s) = match amount.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, amount),
    };
    // Strict Stellar decimal shape, matching the JS mirror: digits
    // before the point, 1..=7 digits after it. ".5", "5.", "+5",
    // whitespace and exponent forms are malformed, never guessed.
    if s.is_empty() || s.len() > 40 {
        return None;
    }
    let (whole, frac) = match s.split_once('.') {
        Some((w, f)) => (w, f),
        None => (s, ""),
    };
    if whole.is_empty()
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || frac.len() > 7
        || (s.contains('.') && frac.is_empty())
        || !frac.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let whole: i128 = if whole.is_empty() {
        0
    } else {
        whole.parse().ok()?
    };
    let mut frac_padded = frac.to_string();
    while frac_padded.len() < 7 {
        frac_padded.push('0');
    }
    let frac: i128 = if frac_padded.is_empty() {
        0
    } else {
        frac_padded.parse().ok()?
    };
    let total = whole.checked_mul(10_000_000)?.checked_add(frac)?;
    Some(if neg { -total } else { total })
}
