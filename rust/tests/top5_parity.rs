//! Rust/JS parity vectors — identical constants asserted in
//! test/top5-parity.test.mjs. Authorization decisions must never disagree.
use aegis_kernel::assurance::*;
use std::collections::BTreeMap;

#[test]
fn chain_hash_parity_vector() {
    let mut p = BTreeMap::new();
    p.insert("n".into(), Json::Int(1));
    p.insert("ok".into(), Json::Bool(true));
    p.insert("label".into(), Json::Str("x".into()));
    let h1 = chain_entry_hash(0, GENESIS_HASH, "audit", &Json::Obj(p), 1766534400000, None);
    assert_eq!(
        h1,
        "3843da0c5a258983047f39d4c2b3eb0f0a1b2964688d91ddb648d473d95b3f28"
    );
    let mut p2 = BTreeMap::new();
    p2.insert("n".into(), Json::Int(2));
    let h2 = chain_entry_hash(1, &h1, "audit", &Json::Obj(p2), 1766534401000, None);
    assert_eq!(
        h2,
        "b19a90258f0528081705f50eecae4db3cb67986b682e2f30fd9c55dc17156f9c"
    );
}

#[test]
fn risk_precedence_parity() {
    use FindingSeverity::*;
    assert_eq!(aggregate_risk(&[]), RiskVerdict::Go);
    assert_eq!(aggregate_risk(&[Risky]), RiskVerdict::Risky);
    assert_eq!(
        aggregate_risk(&[Risky, Unverified]),
        RiskVerdict::Unverified
    );
    assert_eq!(aggregate_risk(&[Unverified, Fail]), RiskVerdict::WillFail);
    assert!(RiskVerdict::Go.may_sign());
    assert!(!RiskVerdict::Unverified.may_sign());
}

#[test]
fn lifecycle_parity_spot_checks() {
    use LifecycleState::*;
    assert!(Draft.can_transition(Validated));
    assert!(!Draft.can_transition(Settled));
    assert!(!Unknown.can_transition(Draft));
    assert!(!Settled.can_transition(Recovery));
    assert!(Unknown.can_transition(Recovery));
    // Property: no state transitions to itself; terminals have no exits.
    for s in LifecycleState::ALL {
        assert!(!s.can_transition(s), "self transition {}", s.label());
    }
    for t in [Settled, Released] {
        for s in LifecycleState::ALL {
            assert!(!t.can_transition(s));
        }
    }
}

#[test]
fn newtypes_reject_invalid() {
    assert!(Stroops::parse("0").is_none());
    assert!(Stroops::parse("-1").is_none());
    assert!(Stroops::parse("1.00000001").is_none());
    assert_eq!(Stroops::parse("1.5").unwrap().get(), 15_000_000);
    assert!(AccountId::parse(&format!("S{}", "A".repeat(55))).is_none());
    assert!(AccountId::parse(&format!("G{}", "A".repeat(55))).is_some());
    assert!(IdempotencyKey::parse("").is_none());
    assert!(IdempotencyKey::parse("ok-key-1").is_some());
}

/// Deterministic property sweep (seeded LCG, 1000 cases): aggregate_risk
/// precedence + lifecycle invariants never panic / never authorize wrongly.
#[test]
fn property_sweep_1000() {
    let mut seed: u64 = 0x2545F4914F6CDD1D;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for _ in 0..1000 {
        let n = (next() % 5) as usize;
        let sevs: Vec<FindingSeverity> = (0..n)
            .map(|_| match next() % 4 {
                0 => FindingSeverity::Fail,
                1 => FindingSeverity::Risky,
                2 => FindingSeverity::Unverified,
                _ => FindingSeverity::Info,
            })
            .collect();
        let v = aggregate_risk(&sevs);
        if sevs.contains(&FindingSeverity::Fail) {
            assert_eq!(v, RiskVerdict::WillFail);
        }
        if v == RiskVerdict::Go {
            assert!(!sevs.iter().any(|s| *s != FindingSeverity::Info));
        }
        let a = LifecycleState::ALL[(next() % 13) as usize];
        let b = LifecycleState::ALL[(next() % 13) as usize];
        if a == LifecycleState::Unknown {
            assert!(!a.can_transition(LifecycleState::Draft));
            let _ = b;
        }
    }
}
