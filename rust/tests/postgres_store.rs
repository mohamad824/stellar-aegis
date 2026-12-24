//! PostgreSQL transactional store integration tests (final hardening,
//! Zul 24 Dec 2026). Runs only with `--features postgres` and
//! AEGIS_PG_URL set (CI service against real PostgreSQL).
//!
//! Covered: verified settlement acceptance matrix, 8- and 20-client
//! races, different keys, missing-key similarity, expiration,
//! settlement-vs-release race, concurrent settlement, rollback,
//! connection interruption (backend termination) and reconnect
//! persistence, partition fail-closed. Multi-client simulation
//! against one real PostgreSQL server — NOT production multi-server
//! deployment/failover proof.
#![cfg(feature = "postgres")]

use aegis_kernel::guard::*;
use aegis_kernel::pg_store::PgGuardStore;
use aegis_kernel::settlement::{LedgerOperation, LedgerTransaction, SettlementProof};

const SRC: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DST: &str = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ";

/// In CI a missing AEGIS_PG_URL is a hard failure, never a silent skip.
fn pg_url() -> String {
    match std::env::var("AEGIS_PG_URL") {
        Ok(url) => url,
        Err(_) if std::env::var_os("CI").is_some() => {
            panic!("AEGIS_PG_URL unset in CI; PostgreSQL tests must not be skipped")
        }
        Err(_) => {
            eprintln!("AEGIS_PG_URL unset; skipping PostgreSQL integration tests locally");
            std::process::exit(0);
        }
    }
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

fn race(clients: usize, key: &str) -> Vec<ReserveOutcome> {
    let url = pg_url();
    let handles: Vec<_> = (0..clients)
        .map(|i| {
            let url = url.clone();
            let key = key.to_string();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                store
                    .reserve(
                        &pay(&key),
                        &format!("host-{i}"),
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
fn postgres_eight_and_twenty_clients_one_winner() {
    for clients in [8usize, 20] {
        let outcomes = race(clients, &unique("race"));
        let winners = outcomes.iter().filter(|o| o.reserved).count();
        assert_eq!(winners, 1, "exactly one of {clients} clients may win");
        println!("PG RACE EXECUTED: {clients} clients, {winners} winner(s)");
    }
}

#[test]
fn postgres_different_keys_all_win_missing_key_similar_one_wins() {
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
    let url = pg_url();
    let mut store = PgGuardStore::connect(&url).unwrap();
    let key = unique("verified");
    let id = store
        .reserve(&pay(&key), "host", false, Some(DEFAULT_TTL_MS), 0)
        .unwrap()
        .reservation_id
        .unwrap();
    assert!(matches!(
        store
            .mark_settled_verified(&id, "wrong", &ledger_tx(true, "h1"), None)
            .unwrap(),
        Err(SettlementProof::HashMismatch { .. })
    ));
    assert!(store.holds(&id, &pay(&key)).unwrap());
    assert!(matches!(
        store
            .mark_settled_verified(&id, "h1", &ledger_tx(false, "h1"), None)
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
        let mut tx = ledger_tx(true, "h1");
        mutate(&mut tx);
        assert!(
            store
                .mark_settled_verified(&id, "h1", &tx, None)
                .unwrap()
                .is_err(),
            "{tx:?}"
        );
        assert!(store.holds(&id, &pay(&key)).unwrap());
    }
    let mut ambiguous = ledger_tx(true, "h1");
    ambiguous.operations.push(ambiguous.operations[0].clone());
    assert!(matches!(
        store
            .mark_settled_verified(&id, "h1", &ambiguous, None)
            .unwrap(),
        Err(SettlementProof::Ambiguous { matches: 2, .. })
    ));
    assert_eq!(
        store
            .mark_settled_verified(&id, "h1", &ambiguous, Some(1))
            .unwrap()
            .unwrap(),
        SettleOutcome::Settled
    );
    assert_eq!(
        store
            .mark_settled_verified(&id, "h1", &ambiguous, Some(1))
            .unwrap()
            .unwrap(),
        SettleOutcome::AlreadySettled
    );
    assert!(store
        .mark_settled_verified(&id, "h2", &ledger_tx(true, "h2"), None)
        .unwrap()
        .is_err());
    assert_eq!(store.release(&id).unwrap(), ReleaseOutcome::Settled);
    println!("PG VERIFIED SETTLEMENT EXECUTED: matrix rejected, valid settled once");
}

#[test]
fn postgres_concurrent_settlement_and_settlement_release_race() {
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
                    .mark_settled_verified(&id, "h1", &ledger_tx(true, "h1"), None)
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

    for round in 0..8 {
        let key = unique(&format!("settle-release-{round}"));
        let mut setup = PgGuardStore::connect(&url).unwrap();
        let id = setup
            .reserve(&pay(&key), "host", false, Some(DEFAULT_TTL_MS), 0)
            .unwrap()
            .reservation_id
            .unwrap();
        let settle = {
            let url = url.clone();
            let id = id.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                store.mark_settled_verified(&id, "h1", &ledger_tx(true, "h1"), None)
            })
        };
        let release = {
            let url = url.clone();
            let id = id.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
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
    println!("PG SETTLEMENT-RELEASE RACE EXECUTED: 8 rounds, exactly one winner each");
}

#[test]
fn postgres_expiration_rollback_reconnect_and_connection_interruption() {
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
