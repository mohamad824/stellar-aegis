//! Preflight verdict aggregation (Gatecheck half of Aegis).
//! GO is not a guarantee; it means no known blocker was found.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    /// Payment will fail on-chain as built (e.g. op_no_trust, look-alike issuer).
    WillFail,
    /// Payment may land but carries a named risk the operator must accept.
    Risky,
    /// Informational only.
    Info,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    pub code: String,
    pub severity: Severity,
    pub detail: String,
}

impl Finding {
    pub fn new(code: &str, severity: Severity, detail: &str) -> Self {
        Finding {
            code: code.into(),
            severity,
            detail: detail.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Go,
    Risky,
    WillFail,
}

impl Verdict {
    pub fn label(&self) -> &'static str {
        match self {
            Verdict::Go => "GO",
            Verdict::Risky => "RISKY",
            Verdict::WillFail => "WILL FAIL",
        }
    }
    /// Only WILL FAIL (and RISKY, if the operator wants it) needs a repair
    /// plan; GO never fabricates one.
    pub fn needs_repair(&self) -> bool {
        !matches!(self, Verdict::Go)
    }
}

/// Aggregate findings into one verdict: any WILL FAIL dominates, then any
/// RISKY, else GO. Empty findings = GO (with the not-a-guarantee caveat
/// carried by every surface that prints it).
pub fn aggregate(findings: &[Finding]) -> Verdict {
    if findings.iter().any(|f| f.severity == Severity::WillFail) {
        Verdict::WillFail
    } else if findings.iter().any(|f| f.severity == Severity::Risky) {
        Verdict::Risky
    } else {
        Verdict::Go
    }
}
