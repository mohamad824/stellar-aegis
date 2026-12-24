//! PostgreSQL transactional store integration tests (final hardening,
//! Zul 24 Dec 2026). Runs only with `--features postgres` and
//! AEGIS_PG_URL set (CI service against real PostgreSQL).
//!
//! Covered: verified settlement acceptance matrix, barrier-synchronized
//! 8/32/100-client races (one winner), separate-process multi-instance
//! race, different keys, missing-key similarity, lease expiration
//! boundaries, settlement-vs-release and settlement-vs-expiry races,
//! concurrent settlement, malformed-input fail-closed parity, rollback,
//! crash recovery (client process SIGKILLed mid-transition, before
//! commit and after commit before ack), connection interruption
//! (backend termination), reconnect persistence, partition fail-closed.
//! Multi-client/multi-process simulation against ONE real PostgreSQL
//! server — NOT production multi-server deployment, partition,
//! failover, replication or clock-skew proof. CI greps the EXECUTED
//! markers below, so a silently skipped suite fails the job.
#![cfg(feature = "postgres")]

use aegis_kernel::guard::*;
use aegis_kernel::pg_store::{PgGuardStore, ReservationBinding};
use aegis_kernel::settlement::{
    LedgerEvidence, LedgerOperation, LedgerTransaction, SettlementProof,
};

const SRC: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DST: &str = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ";

/// In CI a missing AEGIS_PG_URL is a hard failure, never a silent skip.
fn pg_url() -> String {
    match std::env::var("AEGIS_PG_URL") {
        Ok(url) => url,
        Err(_)
            if std::env::var_os("CI").is_some()
                || std::env::var_os("AEGIS_PG_REQUIRE").is_some() =>
        {
            panic!("AEGIS_PG_URL unset while PostgreSQL tests are required; must not skip")
        }
        Err(_) => {
            eprintln!("AEGIS_PG_URL unset; skipping PostgreSQL integration tests locally");
            std::process::exit(0);
        }
    }
}

/// Serialize the suite's tests (not the clients inside them): all
/// tests share one table and use synthetic clocks, so one test
/// advancing its clock to prove expiry would otherwise purge a
/// parallel test's live leases — the caller-clock purge hazard the
/// store documents. Races inside a test stay fully concurrent.
fn pg_serial() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn unique(tag: &str) -> String {
    format!(
        "{tag}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    )
}

fn pay(key: &str) -> Payout {
    Payout {
        sender: SRC.into(),
        destination: DST.into(),
        asset: "XLM".into(),
        amount: "5".into(),
        memo: "salary".into(),
        idempotency_key: Some(key.into()),
    }
}

fn ledger_tx(successful: bool, hash: &str) -> LedgerTransaction {
    LedgerTransaction {
        hash: hash.into(),
        successful,
        ledger: 50_001,
        source: SRC.into(),
        memo: "salary".into(),
        operations: vec![LedgerOperation {
            op_type: "payment".into(),
            source: None,
            destination: Some(DST.into()),
            asset: Some("XLM".into()),
            amount: Some("5.0000000".into()),
        }],
    }
}

/// Barrier-synchronized race: every client connects first, then all
/// reserve at once. Clients are labelled across 4 simulated
/// instances; each holds its own connection to the one server.
fn race(clients: usize, key: &str) -> Vec<ReserveOutcome> {
    let url = pg_url();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(clients));
    let handles: Vec<_> = (0..clients)
        .map(|i| {
            let url = url.clone();
            let key = key.to_string();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                barrier.wait();
                store
                    .reserve(
                        &pay(&key),
                        &format!("instance-{}/client-{i}", i % 4),
                        false,
                        Some(DEFAULT_TTL_MS),
                        0,
                    )
                    .unwrap()
            })
        })
        .collect();
    handles.into_iter().map(|h| h.join().unwrap()).collect()
}

#[test]
fn postgres_8_32_100_200_clients_one_winner() {
    let _serial = pg_serial();
    let url = pg_url();
    for clients in [8usize, 32, 100, 200] {
        let key = unique(&format!("race-{clients}"));
        let outcomes = race(clients, &key);
        let winners: Vec<_> = outcomes.iter().filter(|o| o.reserved).collect();
        assert_eq!(winners.len(), 1, "exactly one of {clients} clients may win");
        assert!(
            outcomes
                .iter()
                .filter(|o| !o.reserved)
                .all(|o| matches!(o.check, Check::Blocked { .. }) && o.reservation_id.is_none()),
            "every loser of {clients} must be hard-blocked, never error or half-reserve"
        );
        let mut store = PgGuardStore::connect(&url).unwrap();
        assert_eq!(
            store.reservation_count_for_key(SRC, &key).unwrap(),
            1,
            "exactly one row may exist for the raced key"
        );
        assert!(store
            .holds_at(winners[0].reservation_id.as_deref().unwrap(), &pay(&key), 1)
            .unwrap());
        assert!(matches!(
            store.check(&pay(&key), 1).unwrap(),
            Check::Blocked { .. }
        ));
        println!(
            "PG RACE EXECUTED: {clients} clients across 4 simulated instances, 1 winner, {} blocked",
            clients - 1
        );
    }
}

#[test]
fn postgres_different_keys_all_win_missing_key_similar_one_wins() {
    let _serial = pg_serial();
    let url = pg_url();
    let base = unique("diff");
    let handles: Vec<_> = (0..20)
        .map(|i| {
            let url = url.clone();
            let key = format!("{base}-{i}");
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                store
                    .reserve(&pay(&key), "host", false, Some(DEFAULT_TTL_MS), 0)
                    .unwrap()
            })
        })
        .collect();
    let outcomes: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(outcomes.iter().filter(|o| o.reserved).count(), 20);
    println!("PG DIFFERENT-KEYS EXECUTED: 20 clients, 20 winners");

    let memo = unique("similar");
    let handles: Vec<_> = (0..8)
        .map(|_| {
            let url = url.clone();
            let memo = memo.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                let mut payout = pay("unused");
                payout.idempotency_key = None;
                payout.memo = memo;
                store
                    .reserve(&payout, "host", false, Some(DEFAULT_TTL_MS), 0)
                    .unwrap()
            })
        })
        .collect();
    let outcomes: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(outcomes.iter().filter(|o| o.reserved).count(), 1);
    println!("PG MISSING-KEY SIMILAR EXECUTED: 8 clients, 1 winner");
}

#[test]
fn postgres_verified_settlement_acceptance_matrix() {
    let _serial = pg_serial();
    let url = pg_url();
    let mut store = PgGuardStore::connect(&url).unwrap();
    let key = unique("verified");
    let hash = unique("matrix-hash");
    let id = store
        .reserve(&pay(&key), "host", false, Some(DEFAULT_TTL_MS), 0)
        .unwrap()
        .reservation_id
        .unwrap();
    assert!(matches!(
        store
            .mark_settled_verified(&id, "wrong", &ledger_tx(true, &hash), None)
            .unwrap(),
        Err(SettlementProof::HashMismatch { .. })
    ));
    assert!(store.holds(&id, &pay(&key)).unwrap());
    assert!(matches!(
        store
            .mark_settled_verified(&id, &hash, &ledger_tx(false, &hash), None)
            .unwrap(),
        Err(SettlementProof::FailedOnChain { .. })
    ));
    for mutate in [
        |tx: &mut LedgerTransaction| tx.operations[0].destination = Some(SRC.into()),
        |tx: &mut LedgerTransaction| tx.operations[0].asset = Some("USDC:ISSUER".into()),
        |tx: &mut LedgerTransaction| tx.operations[0].amount = Some("6".into()),
        |tx: &mut LedgerTransaction| tx.operations[0].source = Some(DST.into()),
        |tx: &mut LedgerTransaction| tx.memo = "other".into(),
        |tx: &mut LedgerTransaction| tx.operations.clear(),
    ] {
        let mut tx = ledger_tx(true, &hash);
        mutate(&mut tx);
        assert!(
            store
                .mark_settled_verified(&id, &hash, &tx, None)
                .unwrap()
                .is_err(),
            "{tx:?}"
        );
        assert!(store.holds(&id, &pay(&key)).unwrap());
    }
    let mut ambiguous = ledger_tx(true, &hash);
    ambiguous.operations.push(ambiguous.operations[0].clone());
    assert!(matches!(
        store
            .mark_settled_verified(&id, &hash, &ambiguous, None)
            .unwrap(),
        Err(SettlementProof::Ambiguous { matches: 2, .. })
    ));
    assert_eq!(
        store
            .mark_settled_verified(&id, &hash, &ambiguous, Some(1))
            .unwrap()
            .unwrap(),
        SettleOutcome::Settled
    );
    assert_eq!(
        store
            .mark_settled_verified(&id, &hash, &ambiguous, Some(1))
            .unwrap()
            .unwrap(),
        SettleOutcome::AlreadySettled
    );
    assert!(store
        .mark_settled_verified(
            &id,
            &unique("other-hash"),
            &ledger_tx(true, &unique("other-hash")),
            None
        )
        .unwrap()
        .is_err());
    assert_eq!(store.release(&id).unwrap(), ReleaseOutcome::Settled);
    println!("PG VERIFIED SETTLEMENT EXECUTED: matrix rejected, valid settled once");
}

#[test]
fn postgres_concurrent_settlement_and_settlement_release_race() {
    let _serial = pg_serial();
    let url = pg_url();
    let key = unique("settle-race");
    let mut store = PgGuardStore::connect(&url).unwrap();
    let id = store
        .reserve(&pay(&key), "host", false, Some(DEFAULT_TTL_MS), 0)
        .unwrap()
        .reservation_id
        .unwrap();
    let handles: Vec<_> = (0..8)
        .map(|_| {
            let url = url.clone();
            let id = id.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                store
                    .mark_settled_verified(&id, &id.clone(), &ledger_tx(true, &id.clone()), None)
                    .unwrap()
                    .unwrap()
            })
        })
        .collect();
    let outcomes: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(
        outcomes
            .iter()
            .filter(|o| **o == SettleOutcome::Settled)
            .count(),
        1
    );
    assert_eq!(
        outcomes
            .iter()
            .filter(|o| **o == SettleOutcome::AlreadySettled)
            .count(),
        7
    );
    println!("PG CONCURRENT SETTLEMENT EXECUTED: 8 clients, 1 settled, 7 idempotent");

    for round in 0..16 {
        let key = unique(&format!("settle-release-{round}"));
        let mut setup = PgGuardStore::connect(&url).unwrap();
        let id = setup
            .reserve(&pay(&key), "host", false, Some(DEFAULT_TTL_MS), 0)
            .unwrap()
            .reservation_id
            .unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let settle = {
            let url = url.clone();
            let id = id.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                barrier.wait();
                store.mark_settled_verified(&id, &id.clone(), &ledger_tx(true, &id.clone()), None)
            })
        };
        let release = {
            let url = url.clone();
            let id = id.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                barrier.wait();
                store.release(&id)
            })
        };
        let settled = settle.join().unwrap().unwrap();
        let released = release.join().unwrap().unwrap();
        match (settled, released) {
            (Ok(SettleOutcome::Settled), ReleaseOutcome::Settled) => {}
            (Ok(SettleOutcome::Unknown), ReleaseOutcome::Released) => {}
            other => panic!("settlement/release race corrupted state: {other:?}"),
        }
    }
    println!("PG SETTLEMENT-RELEASE RACE EXECUTED: 16 rounds, exactly one winner each");
}

#[test]
fn postgres_expiration_rollback_reconnect_and_connection_interruption() {
    let _serial = pg_serial();
    let url = pg_url();
    let mut store = PgGuardStore::connect(&url).unwrap();
    let key = unique("expiry");
    assert!(
        store
            .reserve(&pay(&key), "host", false, Some(10), 0)
            .unwrap()
            .reserved
    );
    assert!(
        !store
            .reserve(&pay(&key), "host", false, Some(10), 5)
            .unwrap()
            .reserved
    );
    assert!(
        store
            .reserve(&pay(&key), "host", false, Some(10), 11)
            .unwrap()
            .reserved
    );
    println!("PG EXPIRATION EXECUTED: expired lease freed, live lease blocked");

    let key = unique("rollback");
    store.transaction_rollback_probe(&pay(&key), 0).unwrap();
    assert!(
        store
            .reserve(&pay(&key), "host", false, Some(DEFAULT_TTL_MS), 1)
            .unwrap()
            .reserved
    );
    println!("PG ROLLBACK EXECUTED: rolled-back reservation left no residue");

    let key = unique("restart");
    let id = store
        .reserve(&pay(&key), "host", false, Some(DEFAULT_TTL_MS), 0)
        .unwrap()
        .reservation_id
        .unwrap();
    drop(store);
    let mut reconnected = PgGuardStore::connect(&url).unwrap();
    assert!(reconnected.holds(&id, &pay(&key)).unwrap());
    assert!(
        !reconnected
            .reserve(&pay(&key), "host-b", false, Some(DEFAULT_TTL_MS), 1)
            .unwrap()
            .reserved
    );
    println!("PG RECONNECT EXECUTED: reservation persists across connections");

    let mut victim = PgGuardStore::connect(&url).unwrap();
    let pid = victim.backend_pid().unwrap();
    assert!(reconnected.terminate_backend(pid).unwrap());
    let interrupted = victim.reserve(
        &pay(&unique("interrupted")),
        "victim",
        false,
        Some(DEFAULT_TTL_MS),
        0,
    );
    assert!(interrupted.is_err(), "interrupted client must fail closed");
    assert!(reconnected.holds(&id, &pay(&key)).unwrap());
    println!("PG CONNECTION INTERRUPTION EXECUTED: fail-closed, state intact");
}

#[test]
fn postgres_partition_fail_closed_then_heal_blocked() {
    let _serial = pg_serial();
    let url = pg_url();
    let key = unique("partition");
    let mut host_a = PgGuardStore::connect(&url).unwrap();
    assert!(
        host_a
            .reserve(&pay(&key), "host-a", false, Some(DEFAULT_TTL_MS), 0)
            .unwrap()
            .reserved
    );
    let partitioned = PgGuardStore::connect("postgres://postgres:aegis@127.0.0.1:1/aegis");
    assert!(partitioned.is_err(), "partitioned host must fail closed");
    let mut host_b = PgGuardStore::connect(&url).unwrap();
    assert!(
        !host_b
            .reserve(&pay(&key), "host-b", false, Some(DEFAULT_TTL_MS), 1)
            .unwrap()
            .reserved
    );
    println!("PG PARTITION EXECUTED: fail-closed, heal blocked");
}

#[test]
fn postgres_settlement_vs_many_releases_one_winner() {
    let _serial = pg_serial();
    let url = pg_url();
    for round in 0..6 {
        let key = unique(&format!("settle-many-release-{round}"));
        let mut setup = PgGuardStore::connect(&url).unwrap();
        let id = setup
            .reserve(&pay(&key), "host", false, Some(DEFAULT_TTL_MS), 0)
            .unwrap()
            .reservation_id
            .unwrap();
        drop(setup);
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
        let settle = {
            let url = url.clone();
            let id = id.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                barrier.wait();
                store
                    .mark_settled_verified(&id, &id.clone(), &ledger_tx(true, &id.clone()), None)
                    .unwrap()
                    .unwrap()
            })
        };
        let releases: Vec<_> = (0..7)
            .map(|_| {
                let url = url.clone();
                let id = id.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    let mut store = PgGuardStore::connect(&url).unwrap();
                    barrier.wait();
                    store.release(&id).unwrap()
                })
            })
            .collect();
        let settled = settle.join().unwrap();
        let released: Vec<_> = releases.into_iter().map(|h| h.join().unwrap()).collect();
        let release_wins = released
            .iter()
            .filter(|o| **o == ReleaseOutcome::Released)
            .count();
        match settled {
            SettleOutcome::Settled => assert_eq!(
                release_wins, 0,
                "settled record must never also be released (round {round})"
            ),
            SettleOutcome::Unknown => assert_eq!(
                release_wins, 1,
                "exactly one release may win when settlement loses (round {round})"
            ),
            other => panic!("unexpected settlement outcome {other:?} in round {round}"),
        }
        let mut store = PgGuardStore::connect(&url).unwrap();
        assert_eq!(
            store.reservation_count_for_key(SRC, &key).unwrap(),
            if settled == SettleOutcome::Settled {
                1
            } else {
                0
            }
        );
    }
    println!(
        "PG SETTLEMENT-VS-MANY-RELEASES EXECUTED: 6 rounds, 1 settler vs 7 releasers, one winner"
    );
}

#[test]
fn postgres_settlement_vs_lease_expiry_race_one_winner() {
    let _serial = pg_serial();
    // A lease expires while its holder records verified settlement
    // and another instance re-reserves the same key at a post-expiry
    // clock. Exactly one side may win: settled-and-blocked, or
    // purged-and-re-reserved with the old settlement Unknown. Both
    // winning would be a double-pay window.
    let url = pg_url();
    for round in 0..12 {
        let key = unique(&format!("settle-expiry-{round}"));
        let mut setup = PgGuardStore::connect(&url).unwrap();
        let id = setup
            .reserve(&pay(&key), "instance-a", false, Some(10), 0)
            .unwrap()
            .reservation_id
            .unwrap();
        drop(setup);
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let settle = {
            let url = url.clone();
            let id = id.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                barrier.wait();
                store
                    .mark_settled_verified(&id, &id.clone(), &ledger_tx(true, &id.clone()), None)
                    .unwrap()
                    .unwrap()
            })
        };
        let re_reserve = {
            let url = url.clone();
            let key = key.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                barrier.wait();
                store
                    .reserve(&pay(&key), "instance-b", false, Some(DEFAULT_TTL_MS), 11)
                    .unwrap()
            })
        };
        let settled = settle.join().unwrap();
        let re_reserved = re_reserve.join().unwrap();
        match (settled, re_reserved.reserved) {
            (SettleOutcome::Settled, false) => {}
            (SettleOutcome::Unknown, true) => {}
            other => panic!(
                "settlement/expiry race double-won or double-lost in round {round}: {other:?}"
            ),
        }
        let mut store = PgGuardStore::connect(&url).unwrap();
        assert_eq!(store.reservation_count_for_key(SRC, &key).unwrap(), 1);
    }
    println!("PG SETTLEMENT-EXPIRY RACE EXECUTED: 12 rounds, exactly one winner each");
}

#[test]
fn postgres_lease_expiration_boundaries_and_settled_never_expires() {
    let _serial = pg_serial();
    let url = pg_url();
    let mut store = PgGuardStore::connect(&url).unwrap();
    let key = unique("lease-boundary");
    let id = store
        .reserve(&pay(&key), "instance-a", false, Some(10), 100)
        .unwrap()
        .reservation_id
        .unwrap();
    // Live lease: holds, blocks a second instance.
    assert!(store.holds_at(&id, &pay(&key), 109).unwrap());
    assert!(
        !store
            .reserve(&pay(&key), "instance-b", false, Some(10), 109)
            .unwrap()
            .reserved
    );
    // Exact expiry instant: no longer holds even before any purge,
    // and a second instance may take the key at that same clock.
    assert!(!store.holds_at(&id, &pay(&key), 110).unwrap());
    let takeover = store
        .reserve(&pay(&key), "instance-b", false, Some(DEFAULT_TTL_MS), 110)
        .unwrap();
    assert!(takeover.reserved);
    let new_id = takeover.reservation_id.unwrap();
    assert_ne!(new_id, id);
    // The expired holder's late settlement is Unknown, never a
    // settlement of the new holder's reservation.
    assert_eq!(
        store
            .mark_settled_verified(&id, &id.clone(), &ledger_tx(true, &id.clone()), None)
            .unwrap()
            .unwrap(),
        SettleOutcome::Unknown
    );
    assert!(store.holds_at(&new_id, &pay(&key), 111).unwrap());
    assert_eq!(store.reservation_count_for_key(SRC, &key).unwrap(), 1);
    println!("PG LEASE BOUNDARY EXECUTED: holds at expiry-1, freed at expiry, late settle Unknown");

    // Settled records never expire, however far the clock advances.
    assert_eq!(
        store
            .mark_settled_verified(
                &new_id,
                &new_id.clone(),
                &ledger_tx(true, &new_id.clone()),
                None
            )
            .unwrap()
            .unwrap(),
        SettleOutcome::Settled
    );
    let far_future = DEFAULT_TTL_MS * 365;
    assert!(matches!(
        store.check(&pay(&key), far_future).unwrap(),
        Check::Blocked { .. }
    ));
    assert!(
        !store
            .reserve(&pay(&key), "instance-c", false, Some(10), far_future)
            .unwrap()
            .reserved
    );
    assert_eq!(store.release(&new_id).unwrap(), ReleaseOutcome::Settled);
    println!("PG SETTLED-NEVER-EXPIRES EXECUTED: settled key blocked at far-future clock");

    // No-key similarity also frees on expiry.
    let memo = unique("similar-expiry");
    let mut payout = pay("unused");
    payout.idempotency_key = None;
    payout.memo = memo;
    assert!(
        store
            .reserve(&payout, "instance-a", false, Some(10), 0)
            .unwrap()
            .reserved
    );
    assert!(
        !store
            .reserve(&payout, "instance-b", false, Some(10), 9)
            .unwrap()
            .reserved
    );
    assert!(
        store
            .reserve(&payout, "instance-b", false, Some(10), 10)
            .unwrap()
            .reserved
    );
    println!("PG SIMILAR-EXPIRY EXECUTED: no-key similar lease freed at expiry");
}

#[test]
fn postgres_malformed_input_fail_closed_parity() {
    let _serial = pg_serial();
    let url = pg_url();
    let mut store = PgGuardStore::connect(&url).unwrap();
    // A live lease that malformed far-future calls must not purge.
    let live_key = unique("malformed-live");
    let live_id = store
        .reserve(
            &pay(&live_key),
            "instance-a",
            false,
            Some(DEFAULT_TTL_MS),
            0,
        )
        .unwrap()
        .reservation_id
        .unwrap();

    let mut variants: Vec<Payout> = Vec::new();
    for mutate in [
        |p: &mut Payout| p.sender = String::new(),
        |p: &mut Payout| p.destination = String::new(),
        |p: &mut Payout| p.asset = String::new(),
        |p: &mut Payout| p.amount = "0".into(),
        |p: &mut Payout| p.amount = "-5".into(),
        |p: &mut Payout| p.amount = "not-a-number".into(),
        |p: &mut Payout| p.idempotency_key = Some(String::new()),
    ] {
        let mut payout = pay(&unique("malformed"));
        mutate(&mut payout);
        variants.push(payout);
    }
    for payout in &variants {
        assert!(
            matches!(store.check(payout, 1).unwrap(), Check::Blocked { .. }),
            "malformed check must block: {payout:?}"
        );
        let outcome = store
            .reserve(payout, "instance-b", true, Some(DEFAULT_TTL_MS), 1)
            .unwrap();
        assert!(!outcome.reserved, "malformed reserve must fail: {payout:?}");
        if let Some(key) = &payout.idempotency_key {
            if !key.is_empty() {
                assert_eq!(store.reservation_count_for_key(SRC, key).unwrap(), 0);
            }
        }
    }
    // Born-expired / overflowing leases and empty operator never reserve.
    let key = unique("malformed-ttl");
    for (reserved_by, ttl, now) in [
        ("instance-b", Some(0), 1),
        ("instance-b", Some(-1), 1),
        ("", Some(DEFAULT_TTL_MS), 1),
        ("   ", Some(DEFAULT_TTL_MS), 1),
        ("instance-b", Some(DEFAULT_TTL_MS), -1),
        ("instance-b", Some(100), i64::MAX - 5),
    ] {
        let outcome = store
            .reserve(&pay(&key), reserved_by, false, ttl, now)
            .unwrap();
        assert!(
            !outcome.reserved,
            "reserved_by={reserved_by:?} ttl={ttl:?} now={now} must not reserve"
        );
    }
    assert_eq!(store.reservation_count_for_key(SRC, &key).unwrap(), 0);
    // Malformed call at a far-future clock purges nothing.
    let mut bad = pay(&unique("malformed-future"));
    bad.amount = "0".into();
    assert!(matches!(
        store.check(&bad, i64::MAX / 2).unwrap(),
        Check::Blocked { .. }
    ));
    assert!(store.holds_at(&live_id, &pay(&live_key), 1).unwrap());
    assert!(
        !store
            .reserve(&pay(&live_key), "instance-b", false, Some(10), 1)
            .unwrap()
            .reserved
    );
    println!("PG MALFORMED FAIL-CLOSED EXECUTED: malformed/TTL/operator/clock refused, live lease intact");

    // Unverified test-only settlement parity: empty and conflicting
    // hashes are Rejected, same hash is idempotent.
    assert_eq!(
        store
            .mark_settled_unverified_test_only(&live_id, "")
            .unwrap(),
        SettleOutcome::Rejected
    );
    assert!(store.holds_at(&live_id, &pay(&live_key), 1).unwrap());
    assert_eq!(
        store
            .mark_settled_unverified_test_only(&live_id, "hx")
            .unwrap(),
        SettleOutcome::Settled
    );
    assert_eq!(
        store
            .mark_settled_unverified_test_only(&live_id, "hx")
            .unwrap(),
        SettleOutcome::AlreadySettled
    );
    assert_eq!(
        store
            .mark_settled_unverified_test_only(&live_id, "other")
            .unwrap(),
        SettleOutcome::Rejected
    );
    println!("PG UNVERIFIED-SETTLE PARITY EXECUTED: empty/conflicting hash rejected");

    // holds_at binding normalization parity: "5.0000000"/"native"
    // binds a "5"/"XLM" reservation; a different amount does not.
    let key = unique("holds-normalized");
    let id = store
        .reserve(&pay(&key), "instance-a", false, Some(DEFAULT_TTL_MS), 0)
        .unwrap()
        .reservation_id
        .unwrap();
    let mut variant = pay(&key);
    variant.amount = "5.0000000".into();
    variant.asset = "native".into();
    assert!(store.holds_at(&id, &variant, 1).unwrap());
    variant.amount = "5.0000001".into();
    assert!(!store.holds_at(&id, &variant, 1).unwrap());
    println!("PG HOLDS NORMALIZATION EXECUTED: stroop/native binding, wrong amount refused");
}

/// Child-process entry point for the multi-process race and crash
/// tests: re-executes this test binary as a separate client process
/// (a simulated instance). Without AEGIS_PG_CHILD_MODE it is inert;
/// the parent tests assert the EXECUTED markers, so an inert child
/// can never masquerade as executed coverage in CI.
#[test]
fn postgres_child_process_helper() {
    let Ok(mode) = std::env::var("AEGIS_PG_CHILD_MODE") else {
        return;
    };
    let url = pg_url();
    let key = std::env::var("AEGIS_PG_CHILD_KEY").unwrap_or_default();
    let ready = std::env::var("AEGIS_PG_CHILD_READY").unwrap_or_default();
    let write_ready = |content: &str| {
        std::fs::write(&ready, content).unwrap();
    };
    let mut store = PgGuardStore::connect(&url).unwrap();
    match mode.as_str() {
        "race-reserve" => {
            let outcome = store
                .reserve(
                    &pay(&key),
                    &format!("process-{}", std::process::id()),
                    false,
                    Some(DEFAULT_TTL_MS),
                    0,
                )
                .unwrap();
            write_ready(&format!(
                "{}:{}",
                outcome.reserved as u8,
                outcome.reservation_id.as_deref().unwrap_or("")
            ));
        }
        "uncommitted-reserve" => {
            store
                .crash_probe_hold_uncommitted_reserve(&pay(&key), 0, 60_000, || write_ready("held"))
                .unwrap();
        }
        "uncommitted-settlement" => {
            let id = std::env::var("AEGIS_PG_CHILD_ID").unwrap();
            store
                .crash_probe_hold_uncommitted_settlement(&id, "h-crash", 60_000, || {
                    write_ready("held")
                })
                .unwrap();
        }
        "uncommitted-release" => {
            let id = std::env::var("AEGIS_PG_CHILD_ID").unwrap();
            store
                .crash_probe_hold_uncommitted_release(&id, 60_000, || write_ready("held"))
                .unwrap();
        }
        "committed-reserve" => {
            // Commit, then die before the caller sees the ack.
            let outcome = store
                .reserve(
                    &pay(&key),
                    "crashing-instance",
                    false,
                    Some(DEFAULT_TTL_MS),
                    0,
                )
                .unwrap();
            assert!(outcome.reserved);
            write_ready(outcome.reservation_id.as_deref().unwrap());
            std::thread::sleep(std::time::Duration::from_millis(60_000));
        }
        "committed-settlement" => {
            let id = std::env::var("AEGIS_PG_CHILD_ID").unwrap();
            assert_eq!(
                store
                    .mark_settled_verified(&id, &id.clone(), &ledger_tx(true, &id.clone()), None)
                    .unwrap()
                    .unwrap(),
                SettleOutcome::Settled
            );
            write_ready("settled");
            std::thread::sleep(std::time::Duration::from_millis(60_000));
        }
        other => panic!("unknown child mode {other}"),
    }
}

fn spawn_child(mode: &str, key: &str, id: Option<&str>) -> (std::process::Child, String) {
    let ready = std::env::temp_dir()
        .join(format!("aegis-pg-{}-{mode}.txt", unique("child")))
        .to_string_lossy()
        .into_owned();
    let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
    cmd.args([
        "--exact",
        "postgres_child_process_helper",
        "--nocapture",
        "--test-threads=1",
    ])
    .env("AEGIS_PG_CHILD_MODE", mode)
    .env("AEGIS_PG_CHILD_KEY", key)
    .env("AEGIS_PG_CHILD_READY", &ready);
    if let Some(id) = id {
        cmd.env("AEGIS_PG_CHILD_ID", id);
    }
    (cmd.spawn().unwrap(), ready)
}

fn wait_ready(child: &mut std::process::Child, ready: &str) -> String {
    for _ in 0..300 {
        if let Ok(content) = std::fs::read_to_string(ready) {
            if !content.is_empty() {
                return content;
            }
        }
        if let Some(status) = child.try_wait().unwrap() {
            panic!("child exited early with {status} before signalling ready");
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    panic!("child never signalled ready at {ready}");
}

/// SIGKILL the child mid-transition (Child::kill) and reap it.
fn kill_child(child: &mut std::process::Child, ready: &str) {
    child.kill().unwrap();
    let status = child.wait().unwrap();
    assert!(!status.success(), "killed child must not exit cleanly");
    let _ = std::fs::remove_file(ready);
}

#[test]
fn postgres_multi_process_race_one_winner() {
    let _serial = pg_serial();
    let url = pg_url();
    let key = unique("process-race");
    let mut children: Vec<_> = (0..8)
        .map(|_| spawn_child("race-reserve", &key, None))
        .collect();
    let mut outcomes = Vec::new();
    for (child, ready) in &mut children {
        outcomes.push(wait_ready(child, ready));
        let status = child.wait().unwrap();
        assert!(status.success(), "race child failed: {status}");
        let _ = std::fs::remove_file(ready);
    }
    let winners: Vec<_> = outcomes.iter().filter(|o| o.starts_with("1:")).collect();
    assert_eq!(
        winners.len(),
        1,
        "exactly one process may win: {outcomes:?}"
    );
    let winner_id = winners[0].trim_start_matches("1:");
    let mut store = PgGuardStore::connect(&url).unwrap();
    assert_eq!(store.reservation_count_for_key(SRC, &key).unwrap(), 1);
    assert!(store.holds_at(winner_id, &pay(&key), 1).unwrap());
    println!("PG MULTI-PROCESS RACE EXECUTED: 8 separate processes, 1 winner, 7 blocked");
}

#[test]
fn postgres_crash_recovery_mid_transition() {
    let _serial = pg_serial();
    let url = pg_url();
    let mut store = PgGuardStore::connect(&url).unwrap();

    // Crash before commit (reserve): uncommitted row and advisory
    // lock die with the process; the key reserves cleanly after.
    let key = unique("crash-uncommitted-reserve");
    let (mut child, ready) = spawn_child("uncommitted-reserve", &key, None);
    wait_ready(&mut child, &ready);
    assert_eq!(store.reservation_count_for_key(SRC, &key).unwrap(), 0);
    kill_child(&mut child, &ready);
    assert!(
        store
            .reserve(&pay(&key), "survivor", false, Some(DEFAULT_TTL_MS), 1)
            .unwrap()
            .reserved,
        "key must reserve after crash rollback (no residue, no leaked lock)"
    );
    assert_eq!(store.reservation_count_for_key(SRC, &key).unwrap(), 1);
    println!(
        "PG CRASH UNCOMMITTED RESERVE EXECUTED: SIGKILL mid-transaction, rolled back, key reusable"
    );

    // Crash before commit (settlement): still reserved after, then
    // verified settlement succeeds exactly once.
    let key = unique("crash-uncommitted-settle");
    let id = store
        .reserve(&pay(&key), "instance-a", false, Some(DEFAULT_TTL_MS), 0)
        .unwrap()
        .reservation_id
        .unwrap();
    let (mut child, ready) = spawn_child("uncommitted-settlement", &key, Some(&id));
    wait_ready(&mut child, &ready);
    assert!(
        store.holds_at(&id, &pay(&key), 1).unwrap(),
        "uncommitted settlement must not be visible to other instances"
    );
    kill_child(&mut child, &ready);
    assert!(store.holds_at(&id, &pay(&key), 1).unwrap());
    assert_eq!(
        store
            .mark_settled_verified(&id, &id.clone(), &ledger_tx(true, &id.clone()), None)
            .unwrap()
            .unwrap(),
        SettleOutcome::Settled
    );
    println!("PG CRASH UNCOMMITTED SETTLEMENT EXECUTED: SIGKILL mid-transition, still reserved, settles once after");

    // Crash before commit (release): reservation survives.
    let key = unique("crash-uncommitted-release");
    let id = store
        .reserve(&pay(&key), "instance-a", false, Some(DEFAULT_TTL_MS), 0)
        .unwrap()
        .reservation_id
        .unwrap();
    let (mut child, ready) = spawn_child("uncommitted-release", &key, Some(&id));
    wait_ready(&mut child, &ready);
    kill_child(&mut child, &ready);
    assert!(store.holds_at(&id, &pay(&key), 1).unwrap());
    assert_eq!(store.release(&id).unwrap(), ReleaseOutcome::Released);
    println!("PG CRASH UNCOMMITTED RELEASE EXECUTED: SIGKILL mid-transition, reservation survives");

    // Crash after commit, before ack (reserve): the reservation is
    // durable; a retry of the same key is blocked, never duplicated.
    let key = unique("crash-committed-reserve");
    let (mut child, ready) = spawn_child("committed-reserve", &key, None);
    let committed_id = wait_ready(&mut child, &ready);
    kill_child(&mut child, &ready);
    assert!(store.holds_at(&committed_id, &pay(&key), 1).unwrap());
    assert!(
        !store
            .reserve(&pay(&key), "retry-instance", false, Some(DEFAULT_TTL_MS), 1)
            .unwrap()
            .reserved
    );
    assert_eq!(store.reservation_count_for_key(SRC, &key).unwrap(), 1);
    println!("PG CRASH COMMITTED RESERVE EXECUTED: SIGKILL after commit before ack, retry blocked, one row");

    // Crash after commit, before ack (settlement): durable settled;
    // retrying settlement is idempotent, release is refused.
    let key = unique("crash-committed-settle");
    let id = store
        .reserve(&pay(&key), "instance-a", false, Some(DEFAULT_TTL_MS), 0)
        .unwrap()
        .reservation_id
        .unwrap();
    let (mut child, ready) = spawn_child("committed-settlement", &key, Some(&id));
    wait_ready(&mut child, &ready);
    kill_child(&mut child, &ready);
    assert_eq!(
        store
            .mark_settled_verified(&id, &id.clone(), &ledger_tx(true, &id.clone()), None)
            .unwrap()
            .unwrap(),
        SettleOutcome::AlreadySettled
    );
    assert_eq!(store.release(&id).unwrap(), ReleaseOutcome::Settled);
    assert!(
        !store
            .reserve(&pay(&key), "retry-instance", false, Some(DEFAULT_TTL_MS), 1)
            .unwrap()
            .reserved
    );
    assert_eq!(store.reservation_count_for_key(SRC, &key).unwrap(), 1);
    println!(
        "PG CRASH COMMITTED SETTLEMENT EXECUTED: SIGKILL after commit before ack, retry idempotent"
    );
}

#[test]
fn pg_chain_no_fork_concurrent_writers() {
    let _serial = pg_serial();
    let url = pg_url();
    // Clean slate for chain table only.
    {
        let mut s = PgGuardStore::connect(&url).unwrap();
        let _ = s.append_chain("genesis-probe", "{}", 1);
    }
    let before = PgGuardStore::connect(&url).unwrap().verify_chain().unwrap();
    let handles: Vec<_> = (0..32)
        .map(|i| {
            let url = url.clone();
            std::thread::spawn(move || {
                let mut s = PgGuardStore::connect(&url).unwrap();
                s.append_chain("audit", &format!("{{\"i\":{i}}}"), 1766534400000 + i)
                    .unwrap()
            })
        })
        .collect();
    let mut idxs: Vec<i64> = handles.into_iter().map(|h| h.join().unwrap().0).collect();
    idxs.sort_unstable();
    idxs.dedup();
    assert_eq!(
        idxs.len(),
        32,
        "every writer got a distinct index (no fork)"
    );
    let after = PgGuardStore::connect(&url).unwrap().verify_chain().unwrap();
    assert_eq!(after, before + 32);
    println!("PG CHAIN NO-FORK EXECUTED: 32 concurrent writers, continuity verified");
}

/// Fase 2/3/4: structured evidence settlement with network binding,
/// freshness/completeness/memo-type gates, expired-lease refusal and
/// database-unique evidence identity across reservations.
#[test]
fn postgres_verified_evidence_binding_and_reuse() {
    let _serial = pg_serial();
    let url = pg_url();
    let mut store = PgGuardStore::connect(&url).unwrap();
    let now = 1_800_000_000_000i64;
    // Unique 64-hex hash per run: evidence identity is DB-unique.
    let seed = unique("evhash");
    let hash: String = (0..64)
        .map(|i| {
            let b = seed.as_bytes()[i % seed.len()] as usize + i;
            "0123456789abcdef".as_bytes()[b % 16] as char
        })
        .collect();
    let binding = ReservationBinding {
        network: Some("testnet".into()),
        plan_digest: Some("b".repeat(64)),
        envelope_digest: Some("c".repeat(64)),
        receipt_digest: None,
        operation_index: Some(0),
    };
    let evidence = |over: &dyn Fn(&mut LedgerEvidence)| {
        let mut ev = LedgerEvidence {
            tx: ledger_tx(true, &hash),
            network: "testnet".into(),
            fetched_at_ms: now - 1_000,
            operations_complete: true,
            memo_type: "text".into(),
            expected_hash: Some(hash.clone()),
            operation_index: Some(0),
        };
        over(&mut ev);
        ev
    };
    let key_a = unique("ev-a");
    let a = store
        .reserve_with_binding(&pay(&key_a), "op", false, None, now, Some(&binding))
        .unwrap();
    assert!(a.reserved);
    let id_a = a.reservation_id.unwrap();
    // Wrong network / stale / partial / hash-memo / wrong index: refused.
    for ev in [
        evidence(&|e| e.network = "public".into()),
        evidence(&|e| e.fetched_at_ms = now - 11 * 60 * 1000),
        evidence(&|e| e.operations_complete = false),
        evidence(&|e| e.memo_type = "hash".into()),
        evidence(&|e| e.operation_index = Some(1)),
        evidence(&|e| e.expected_hash = Some("d".repeat(64))),
    ] {
        let r = store
            .mark_settled_verified_evidence(&id_a, &ev, now)
            .unwrap();
        assert!(r.is_err(), "evidence must be refused: {r:?}");
    }
    // Amount off by one stroop: refused.
    let mut ev = evidence(&|_| {});
    ev.tx.operations[0].amount = Some("5.0000001".into());
    assert!(store
        .mark_settled_verified_evidence(&id_a, &ev, now)
        .unwrap()
        .is_err());
    // Correct evidence settles; replay is AlreadySettled.
    let ev = evidence(&|_| {});
    assert_eq!(
        store
            .mark_settled_verified_evidence(&id_a, &ev, now)
            .unwrap(),
        Ok(SettleOutcome::Settled)
    );
    assert_eq!(
        store
            .mark_settled_verified_evidence(&id_a, &ev, now)
            .unwrap(),
        Ok(SettleOutcome::AlreadySettled)
    );
    // Same evidence cannot settle a second identical reservation.
    let key_b = unique("ev-b");
    let b = store
        .reserve_with_binding(&pay(&key_b), "op", false, None, now, Some(&binding))
        .unwrap();
    let id_b = b.reservation_id.unwrap();
    let reused = store
        .mark_settled_verified_evidence(&id_b, &ev, now)
        .unwrap();
    assert!(
        matches!(reused, Err(SettlementProof::EvidenceReused { .. })),
        "expected EvidenceReused, got {reused:?}"
    );
    // Expired lease refuses settlement.
    let key_c = unique("ev-c");
    let c = store
        .reserve_with_binding(&pay(&key_c), "op", false, Some(1_000), now, Some(&binding))
        .unwrap();
    let id_c = c.reservation_id.unwrap();
    let mut ev2 = evidence(&|e| {
        e.tx.hash = "e".repeat(64);
        e.expected_hash = Some("e".repeat(64));
        e.fetched_at_ms = now + 5_000;
    });
    ev2.tx.hash = "e".repeat(64);
    assert!(store
        .mark_settled_verified_evidence(&id_c, &ev2, now + 5_000)
        .unwrap()
        .is_err());
    println!("PG VERIFIED EVIDENCE BINDING EXECUTED");
}
