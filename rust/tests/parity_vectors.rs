//! Fase 6 differential parity: the identical 10,000 shared vectors
//! (1,250 per category x 8 categories)
//! (test-vectors/parity-vectors.json, independent spec oracle) run
//! against the Rust kernel. JS runs them in
//! test/parity-vectors.test.mjs — any disagreement fails CI.
//! The JSON parser here is test-only; the kernel stays zero-dependency.
use aegis_kernel::assurance::*;
use aegis_kernel::gate::{verify_before_signing, Plan, PlanStep};
use aegis_kernel::guard::{Check, DuplicateGuard, Payout};
use aegis_kernel::receipt::{PaymentReceipt, ReceiptStatus};
use aegis_kernel::settlement::{
    verify_settlement, verify_settlement_at, LedgerOperation, LedgerTransaction, SettlementProof,
};
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, PartialEq)]
enum J {
    Null,
    Bool(bool),
    Int(i64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}
impl J {
    fn get(&self, k: &str) -> &J {
        match self {
            J::Obj(o) => o
                .iter()
                .find(|(n, _)| n == k)
                .map(|(_, v)| v)
                .unwrap_or(&J::Null),
            _ => &J::Null,
        }
    }
    fn s(&self) -> &str {
        match self {
            J::Str(s) => s,
            _ => "",
        }
    }
    fn opt_s(&self) -> Option<String> {
        match self {
            J::Str(s) => Some(s.clone()),
            _ => None,
        }
    }
    fn i(&self) -> i64 {
        match self {
            J::Int(n) => *n,
            _ => 0,
        }
    }
    fn opt_i(&self) -> Option<i64> {
        match self {
            J::Int(n) => Some(*n),
            _ => None,
        }
    }
    fn b(&self) -> bool {
        matches!(self, J::Bool(true))
    }
    fn arr(&self) -> &[J] {
        match self {
            J::Arr(a) => a,
            _ => &[],
        }
    }
}
struct P<'a> {
    b: &'a [u8],
    pos: usize,
}
impl P<'_> {
    fn ws(&mut self) {
        while self.pos < self.b.len() && self.b[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }
    fn val(&mut self) -> J {
        self.ws();
        match self.b[self.pos] {
            b'{' => {
                self.pos += 1;
                let mut o = Vec::new();
                loop {
                    self.ws();
                    if self.b[self.pos] == b'}' {
                        self.pos += 1;
                        break;
                    }
                    let k = match self.val() {
                        J::Str(s) => s,
                        _ => panic!("key"),
                    };
                    self.ws();
                    assert_eq!(self.b[self.pos], b':');
                    self.pos += 1;
                    let v = self.val();
                    o.push((k, v));
                    self.ws();
                    if self.b[self.pos] == b',' {
                        self.pos += 1;
                    }
                }
                J::Obj(o)
            }
            b'[' => {
                self.pos += 1;
                let mut a = Vec::new();
                loop {
                    self.ws();
                    if self.b[self.pos] == b']' {
                        self.pos += 1;
                        break;
                    }
                    a.push(self.val());
                    self.ws();
                    if self.b[self.pos] == b',' {
                        self.pos += 1;
                    }
                }
                J::Arr(a)
            }
            b'"' => {
                self.pos += 1;
                let mut s = String::new();
                loop {
                    let c = self.b[self.pos];
                    self.pos += 1;
                    match c {
                        b'"' => break,
                        b'\\' => {
                            let e = self.b[self.pos];
                            self.pos += 1;
                            match e {
                                b'n' => s.push('\n'),
                                b't' => s.push('\t'),
                                b'r' => s.push('\r'),
                                b'"' => s.push('"'),
                                b'\\' => s.push('\\'),
                                b'/' => s.push('/'),
                                b'u' => {
                                    let hex = std::str::from_utf8(&self.b[self.pos..self.pos + 4])
                                        .unwrap();
                                    let mut cp = u32::from_str_radix(hex, 16).unwrap();
                                    self.pos += 4;
                                    if (0xD800..0xDC00).contains(&cp) {
                                        assert_eq!(&self.b[self.pos..self.pos + 2], b"\\u");
                                        let hex2 = std::str::from_utf8(
                                            &self.b[self.pos + 2..self.pos + 6],
                                        )
                                        .unwrap();
                                        let lo = u32::from_str_radix(hex2, 16).unwrap();
                                        self.pos += 6;
                                        cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                                    }
                                    s.push(char::from_u32(cp).unwrap());
                                }
                                _ => panic!("escape"),
                            }
                        }
                        _ => {
                            let start = self.pos - 1;
                            let len = if c < 0x80 {
                                1
                            } else if c >> 5 == 0b110 {
                                2
                            } else if c >> 4 == 0b1110 {
                                3
                            } else {
                                4
                            };
                            s.push_str(std::str::from_utf8(&self.b[start..start + len]).unwrap());
                            self.pos = start + len;
                        }
                    }
                }
                J::Str(s)
            }
            b't' => {
                self.pos += 4;
                J::Bool(true)
            }
            b'f' => {
                self.pos += 5;
                J::Bool(false)
            }
            b'n' => {
                self.pos += 4;
                J::Null
            }
            _ => {
                let start = self.pos;
                while self.pos < self.b.len()
                    && (self.b[self.pos].is_ascii_digit() || self.b[self.pos] == b'-')
                {
                    self.pos += 1;
                }
                J::Int(
                    std::str::from_utf8(&self.b[start..self.pos])
                        .unwrap()
                        .parse()
                        .unwrap(),
                )
            }
        }
    }
}
fn load() -> J {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test-vectors/parity-vectors.json"
    );
    let text = std::fs::read_to_string(path).expect("parity vectors file");
    P {
        b: text.as_bytes(),
        pos: 0,
    }
    .val()
}
fn cases<'a>(doc: &'a J, cat: &str) -> Vec<&'a J> {
    doc.get("cases")
        .arr()
        .iter()
        .filter(|c| c.get("category").s() == cat)
        .collect()
}
fn payout(j: &J) -> Payout {
    Payout {
        sender: j.get("sender").s().into(),
        destination: j.get("destination").s().into(),
        asset: j.get("asset").s().into(),
        amount: j.get("amount").s().into(),
        memo: j.get("memo").s().into(),
        idempotency_key: j.get("idempotencyKey").opt_s(),
    }
}

#[test]
fn parity_vectors_count() {
    let doc = load();
    assert_eq!(doc.get("count").i(), 10000);
    assert_eq!(doc.get("cases").arr().len(), 10000);
    for c in [
        "verdict",
        "reservation",
        "idempotency",
        "gate",
        "settlement",
        "recovery",
        "receipt",
        "hashchain",
    ] {
        assert_eq!(cases(&doc, c).len(), 1250, "{c}");
    }
    println!("PARITY VECTORS EXECUTED: {} cases", doc.get("count").i());
}

#[test]
fn parity_verdict() {
    let doc = load();
    for c in cases(&doc, "verdict") {
        let sevs: Vec<FindingSeverity> = c
            .get("input")
            .get("severities")
            .arr()
            .iter()
            .map(|s| match s.s() {
                "fail" => FindingSeverity::Fail,
                "risky" => FindingSeverity::Risky,
                "unverified" => FindingSeverity::Unverified,
                _ => FindingSeverity::Info,
            })
            .collect();
        let v = aggregate_risk(&sevs);
        assert_eq!(
            v.label(),
            c.get("expected").get("verdict").s(),
            "{}",
            c.get("id").s()
        );
        assert_eq!(
            v.may_sign(),
            c.get("expected").get("maySign").b(),
            "{}",
            c.get("id").s()
        );
    }
}

fn guard_outcomes(attempts: &[J]) -> Vec<&'static str> {
    let mut g = DuplicateGuard::new();
    attempts
        .iter()
        .map(|a| {
            let r = g.reserve(
                payout(a),
                "parity",
                a.get("confirmSimilar").b(),
                None,
                1_766_534_400_000,
            );
            if r.reserved {
                "reserved"
            } else if matches!(r.check, Check::NeedsConfirmation { .. }) {
                "needs_confirmation"
            } else {
                "blocked"
            }
        })
        .collect()
}
#[test]
fn parity_reservation_and_idempotency() {
    let doc = load();
    for cat in ["reservation", "idempotency"] {
        for c in cases(&doc, cat) {
            let want: Vec<&str> = c
                .get("expected")
                .get("outcomes")
                .arr()
                .iter()
                .map(|o| o.s())
                .collect();
            assert_eq!(
                guard_outcomes(c.get("input").get("attempts").arr()),
                want,
                "{}",
                c.get("id").s()
            );
        }
    }
}

#[test]
fn parity_gate() {
    let doc = load();
    for c in cases(&doc, "gate") {
        let input = c.get("input");
        let steps_j = input.get("steps").arr();
        let mut guard = DuplicateGuard::new();
        let mut ids = Vec::new();
        for s in steps_j {
            let r = guard.reserve(
                payout(s.get("payout")),
                "parity",
                false,
                None,
                1_766_534_400_000,
            );
            ids.push(r.reservation_id.unwrap_or_default());
        }
        let supplied: Vec<String> = match input.get("bindingMode").s() {
            "all" => ids.clone(),
            "none" => vec![],
            "partial" => ids.iter().skip(1).cloned().collect(),
            _ => {
                let mut v = ids.clone();
                v.push(ids[0].clone());
                v
            }
        };
        let plan = Plan {
            steps: steps_j
                .iter()
                .map(|s| PlanStep {
                    step: s.get("step").i() as u32,
                    action: s.get("action").s().into(),
                    signer: s.get("signer").s().into(),
                    has_xdr: s.get("hasXdr").b(),
                    blocked: s.get("blocked").opt_s(),
                    sequence_used: s.get("sequenceUsed").opt_i(),
                    payouts: vec![payout(s.get("payout"))],
                })
                .collect(),
        };
        let mut seqs = HashMap::new();
        if let Some(cur) = input.get("currentSequence").opt_i() {
            seqs.insert(steps_j[0].get("signer").s().to_string(), cur);
        }
        let v = verify_before_signing(
            &plan,
            &guard,
            &supplied,
            &seqs,
            input.get("simulationSafe").b(),
            1_766_534_400_000,
        );
        let e = c.get("expected");
        assert_eq!(v.ok, e.get("ok").b(), "{}", c.get("id").s());
        assert_eq!(v.label, e.get("label").s(), "{}", c.get("id").s());
        let ints = |j: &J| j.arr().iter().map(|x| x.i() as u32).collect::<Vec<_>>();
        assert_eq!(
            v.stale_steps,
            ints(e.get("staleSteps")),
            "{}",
            c.get("id").s()
        );
        assert_eq!(
            v.unverified_steps,
            ints(e.get("unverifiedSteps")),
            "{}",
            c.get("id").s()
        );
        assert_eq!(
            v.blocked_steps,
            ints(e.get("blockedSteps")),
            "{}",
            c.get("id").s()
        );
        assert_eq!(v.bound, e.get("bound").b(), "{}", c.get("id").s());
    }
}

#[test]
fn parity_settlement() {
    let doc = load();
    for c in cases(&doc, "settlement") {
        let input = c.get("input");
        let p = payout(input.get("payout"));
        let txj = input.get("tx");
        let tx = LedgerTransaction {
            hash: txj.get("hash").s().into(),
            successful: txj.get("successful").b(),
            ledger: txj.get("ledger").i(),
            source: txj.get("source").s().into(),
            memo: txj.get("memo").s().into(),
            operations: txj
                .get("operations")
                .arr()
                .iter()
                .map(|op| LedgerOperation {
                    op_type: op.get("type").s().into(),
                    source: op.get("source").opt_s(),
                    destination: op.get("to").opt_s(),
                    asset: op.get("asset").opt_s(),
                    amount: op.get("amount").opt_s(),
                })
                .collect(),
        };
        let proof = match input.get("operationIndex").opt_i() {
            Some(idx) => verify_settlement_at(&p, &tx, idx as usize),
            None => verify_settlement(&p, &tx),
        };
        let (outcome, idx) = match proof {
            SettlementProof::Proven {
                operation_index, ..
            } => ("proven", Some(operation_index as i64)),
            SettlementProof::FailedOnChain { .. } => ("failed_on_chain", None),
            SettlementProof::Ambiguous { .. } => ("ambiguous", None),
            _ => ("no_match", None),
        };
        assert_eq!(
            outcome,
            c.get("expected").get("outcome").s(),
            "{}",
            c.get("id").s()
        );
        assert_eq!(
            idx,
            c.get("expected").get("operationIndex").opt_i(),
            "{}",
            c.get("id").s()
        );
    }
}

#[test]
fn parity_recovery_lifecycle() {
    let doc = load();
    let state = |label: &str| {
        LifecycleState::ALL
            .iter()
            .copied()
            .find(|s| s.label() == label)
            .unwrap()
    };
    for c in cases(&doc, "recovery") {
        let from = state(c.get("input").get("from").s());
        let to = state(c.get("input").get("to").s());
        assert_eq!(
            from.can_transition(to),
            c.get("expected").get("ok").b(),
            "{}",
            c.get("id").s()
        );
    }
}

#[test]
fn parity_receipt() {
    let doc = load();
    for c in cases(&doc, "receipt") {
        let rj = c.get("input").get("receipt");
        let status = match rj.get("status").s() {
            "PROPOSED" => ReceiptStatus::Proposed,
            "EXECUTED" => ReceiptStatus::Executed,
            "VERIFIED" => ReceiptStatus::Verified,
            "FAILED" => ReceiptStatus::Failed,
            _ => ReceiptStatus::Unknown,
        };
        let mut r = PaymentReceipt {
            payment_id: rj.get("paymentId").s().into(),
            sender: rj.get("sender").s().into(),
            destination: rj.get("destination").s().into(),
            asset: rj.get("asset").s().into(),
            amount: rj.get("amount").s().into(),
            memo: rj.get("memo").s().into(),
            idempotency_key: rj.get("idempotencyKey").opt_s(),
            preflight_verdict: rj.get("preflightVerdict").s().into(),
            final_gate_result: rj.get("finalGateResult").s().into(),
            status,
            transaction_hash: rj.get("transactionHash").opt_s(),
            operation_index: rj.get("operationIndex").opt_i().map(|n| n as usize),
            ledger: rj.get("ledger").opt_i(),
            ledger_verification_result: rj.get("ledgerVerificationResult").s().into(),
            recovery_actions: rj
                .get("recoveryActions")
                .arr()
                .iter()
                .map(|a| a.s().into())
                .collect(),
            reconciliation_result: rj.get("reconciliationResult").s().into(),
            issued_at_ms: rj.get("issuedAtMs").i(),
            evidence_fetched_at_ms: rj.get("evidenceFetchedAtMs").i(),
            evidence_freshness_ms: rj.get("evidenceFreshnessMs").i(),
            integrity_digest: String::new(),
        };
        r.seal();
        assert_eq!(
            r.integrity_digest,
            c.get("expected").get("digest").s(),
            "{}",
            c.get("id").s()
        );
        if c.get("input").get("tamper").b() {
            r.amount = "999".into();
        }
        assert_eq!(
            r.verify().is_ok(),
            c.get("expected").get("ok").b(),
            "{}",
            c.get("id").s()
        );
    }
}

fn to_json(j: &J) -> Json {
    match j {
        J::Null => Json::Null,
        J::Bool(b) => Json::Bool(*b),
        J::Int(n) => Json::Int(*n),
        J::Str(s) => Json::Str(s.clone()),
        J::Arr(a) => Json::Arr(a.iter().map(to_json).collect()),
        J::Obj(o) => Json::Obj(
            o.iter()
                .map(|(k, v)| (k.clone(), to_json(v)))
                .collect::<BTreeMap<_, _>>(),
        ),
    }
}
#[test]
fn parity_hashchain() {
    let doc = load();
    for c in cases(&doc, "hashchain") {
        let entries = c.get("input").get("entries").arr();
        let mut prev = GENESIS_HASH.to_string();
        let mut hashes = Vec::new();
        for e in entries {
            assert_eq!(e.get("prevHash").s(), prev, "{}", c.get("id").s());
            let h = chain_entry_hash(
                e.get("index").i(),
                &prev,
                e.get("type").s(),
                &to_json(e.get("payload")),
                e.get("atMs").i(),
                e.get("expiresAtMs").opt_i(),
            );
            hashes.push(h.clone());
            prev = h;
        }
        let want: Vec<&str> = c
            .get("expected")
            .get("hashes")
            .arr()
            .iter()
            .map(|h| h.s())
            .collect();
        assert_eq!(hashes, want, "{}", c.get("id").s());
        assert_eq!(
            prev,
            c.get("expected").get("head").s(),
            "{}",
            c.get("id").s()
        );
        // Tamper: mutating the payload at tamperIndex must break its hash.
        if let Some(ti) = c.get("input").get("tamperIndex").opt_i() {
            let e = &entries[ti as usize];
            let mut payload = to_json(e.get("payload"));
            if let Json::Obj(ref mut o) = payload {
                o.insert("n".into(), Json::Int(424242));
            }
            let h = chain_entry_hash(
                e.get("index").i(),
                e.get("prevHash").s(),
                e.get("type").s(),
                &payload,
                e.get("atMs").i(),
                None,
            );
            assert_ne!(h, hashes[ti as usize], "{}", c.get("id").s());
            assert!(!c.get("expected").get("ok").b());
        } else {
            assert!(c.get("expected").get("ok").b());
        }
    }
}

// Regression (CI run 51674362880): malformed / missing / boundary /
// overflow / duplicate / UNKNOWN inputs fail closed identically to JS.
#[test]
fn parity_edge_regression() {
    let base = Payout {
        sender: "GAAA".into(),
        destination: "GBBB".into(),
        asset: "XLM".into(),
        amount: "1".into(),
        memo: String::new(),
        idempotency_key: Some("edge-1".into()),
    };
    for amount in [
        "0",
        "-5",
        "1.00000001",
        "1e3",
        "NaN",
        "",
        ".5",
        "5.",
        "922337203685.4775808",
        "999999999999999999999999999999999999999999",
    ] {
        assert!(
            !Payout {
                amount: amount.into(),
                ..base.clone()
            }
            .is_well_formed(),
            "{amount}"
        );
    }
    assert!(Payout {
        amount: "922337203685.4775807".into(),
        ..base.clone()
    }
    .is_well_formed());
    assert!(Payout {
        amount: "0.0000001".into(),
        ..base.clone()
    }
    .is_well_formed());
    assert!(!Payout {
        sender: String::new(),
        ..base.clone()
    }
    .is_well_formed());
    assert!(!Payout {
        destination: String::new(),
        ..base.clone()
    }
    .is_well_formed());
    assert!(!Payout {
        asset: String::new(),
        ..base.clone()
    }
    .is_well_formed());
    assert!(!Payout {
        idempotency_key: Some(String::new()),
        ..base.clone()
    }
    .is_well_formed());
    let mut g = DuplicateGuard::new();
    assert!(
        g.reserve(base.clone(), "edge", false, None, 1_766_534_400_000)
            .reserved
    );
    assert!(
        !g.reserve(base, "edge", false, None, 1_766_534_400_000)
            .reserved
    );
    assert_eq!(
        aggregate_risk(&[FindingSeverity::Unverified]).label(),
        "UNVERIFIED"
    );
    assert!(!LifecycleState::Unknown.can_transition(LifecycleState::Reserved));
    assert!(!LifecycleState::Unknown.can_transition(LifecycleState::Draft));
}
