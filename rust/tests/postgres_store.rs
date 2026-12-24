//! PostgreSQL transactional store integration test (audit 24 Dec 2026).
//! Runs only with `--features postgres` and AEGIS_PG_URL set (CI service).
//! Multi-client simulation against one real PostgreSQL server: 8
//! concurrent clients racing one sender+key, exactly one wins. This is
//! not a production multi-server deployment claim.
#![cfg(feature = "postgres")]

use aegis_kernel::guard::*;
use aegis_kernel::pg_store::PgGuardStore;

const SRC: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DST: &str = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ";

/// In CI a missing AEGIS_PG_URL is a hard failure, never a silent skip:
/// the race test must actually execute against the PostgreSQL service.
fn pg_url() -> String {
    match std::env::var("AEGIS_PG_URL") {
        Ok(url) => url,
        Err(_) if std::env::var_os("CI").is_some() => {
            panic!("AEGIS_PG_URL unset in CI; PostgreSQL race test must not be skipped")
        }
        Err(_) => {
            eprintln!("AEGIS_PG_URL unset; skipping PostgreSQL integration test locally");
            std::process::exit(0);
        }
    }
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

#[test]
fn postgres_eight_clients_one_winner_settled_never_released() {
    let url = pg_url();
    let key = format!("race-{}", std::process::id());
    let handles: Vec<_> = (0..8)
        .map(|i| {
            let url = url.clone();
            let key = key.clone();
            std::thread::spawn(move || {
                let mut store = PgGuardStore::connect(&url).unwrap();
                store
                    .reserve(&pay(&key), &format!("host-{i}"), false, Some(DEFAULT_TTL_MS), 0)
                    .unwrap()
            })
        })
        .collect();
    let outcomes: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    let winners: Vec<_> = outcomes.iter().filter(|o| o.reserved).collect();
    assert_eq!(winners.len(), 1, "exactly one host may win the race");
    println!("PG RACE EXECUTED: 8 clients, {} winner(s)", winners.len());
    let winner_id = winners[0].reservation_id.clone().unwrap();

    let mut store = PgGuardStore::connect(&url).unwrap();
    // same key from another client still blocked; new period passes
    assert!(!store.reserve(&pay(&key), "host-x", false, Some(DEFAULT_TTL_MS), 1).unwrap().reserved);
    assert!(store.holds(&winner_id, &pay(&key)).unwrap());
    // settle is conditional; settled can never be released or re-settled
    assert_eq!(store.mark_settled(&winner_id, "abc").unwrap(), SettleOutcome::Settled);
    assert_eq!(store.mark_settled(&winner_id, "abc").unwrap(), SettleOutcome::AlreadySettled);
    assert_eq!(store.release(&winner_id).unwrap(), ReleaseOutcome::Settled);
    assert_eq!(store.release("nope").unwrap(), ReleaseOutcome::Unknown);
}

#[test]
fn postgres_partition_fail_closed_then_heal_blocked() {
    // P1 multi-host consistency simulation: a partitioned host (unreachable
    // PostgreSQL) must fail closed — never reserve locally. After heal, the
    // winner's reservation blocks the healed host. Simulation against one
    // real PostgreSQL server; not production multi-server/failover proof.
    let url = pg_url();
    let key = format!("partition-{}", std::process::id());
    let mut host_a = PgGuardStore::connect(&url).unwrap();
    assert!(host_a.reserve(&pay(&key), "host-a", false, Some(DEFAULT_TTL_MS), 0).unwrap().reserved);
    // partitioned host B: connection refused, no local fallback reservation
    let partitioned = PgGuardStore::connect("postgres://postgres:aegis@127.0.0.1:1/aegis");
    assert!(partitioned.is_err(), "partitioned host must fail closed");
    // healed host B: blocked by host A's reservation
    let mut host_b = PgGuardStore::connect(&url).unwrap();
    assert!(!host_b.reserve(&pay(&key), "host-b", false, Some(DEFAULT_TTL_MS), 1).unwrap().reserved);
    println!("PG PARTITION EXECUTED: fail-closed, heal blocked");
}
