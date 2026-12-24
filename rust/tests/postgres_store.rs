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
    let Ok(url) = std::env::var("AEGIS_PG_URL") else {
        eprintln!("AEGIS_PG_URL unset; skipping PostgreSQL integration test");
        return;
    };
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
