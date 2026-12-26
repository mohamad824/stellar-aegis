//! Transactional PostgreSQL store for the Rust Duplicate Guard
//! (audit 24 Dec 2026: the in-memory kernel store alone cannot prove
//! multi-host safety).
//!
//! The race arbiter is the database itself: UNIQUE(sender,
//! idempotency_key) — concurrent INSERTs of the same sender+key from
//! different hosts, exactly one commits, the rest conflict and are
//! refused. Settle/release are conditional UPDATE/DELETE ...
//! WHERE status='reserved', so a settled record can never be released
//! or overwritten by a racing host. Expired reserved leases are purged
//! before checks; settled records never expire.
//!
//! Honest scope: semantics are integration-tested against a real
//! PostgreSQL server in CI (8/32/100 concurrent clients and separate
//! client processes racing one key, crash-killed client processes
//! mid-transition, lease expiry, settlement-vs-release/expiry races).
//! That is a multi-client/multi-process simulation against ONE
//! server, not a production multi-server deployment with network
//! partition, failover, replication lag or clock-skew proof — those
//! remain operator validation, not a claim. Expiry uses the caller's
//! `now_ms`, so instances must run synchronized clocks; anyone
//! holding database credentials is inside the trust boundary (they
//! could write the table directly), this store arbitrates between
//! cooperating instances, not against credential holders.

use crate::guard::{Check, Payout, ReleaseOutcome, ReserveOutcome, SettleOutcome};
use crate::receipt::sha256_hex;
use crate::settlement::{
    validate_evidence_context, verify_settlement, verify_settlement_at, LedgerEvidence,
    LedgerTransaction, SettlementProof,
};

/// Reservation binding (Fase 3): network/plan/envelope/receipt the
/// reservation was made for. Settlement evidence from another
/// network is refused; digests are stored for audit.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReservationBinding {
    pub network: Option<String>,
    pub plan_digest: Option<String>,
    pub envelope_digest: Option<String>,
    pub receipt_digest: Option<String>,
    pub operation_index: Option<i64>,
}
use crate::{normalize_asset, parse_stroops};
use postgres::{Client, GenericClient, NoTls};

pub const POSTGRES_SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS aegis_reservations (
  reservation_id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  sender TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  fingerprint TEXT NOT NULL,
  destination TEXT NOT NULL,
  asset TEXT NOT NULL,
  amount TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('reserved','settled')),
  reserved_by TEXT NOT NULL,
  reserved_at_ms BIGINT NOT NULL,
  expires_at_ms BIGINT,
  confirmed_similar BOOLEAN NOT NULL DEFAULT FALSE,
  hash TEXT,
  settled_ledger BIGINT,
  settled_operation_index BIGINT,
  settlement_evidence_digest TEXT,
  UNIQUE (sender, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_aegis_fingerprint
  ON aegis_reservations (fingerprint);
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS settled_ledger BIGINT;
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS settled_operation_index BIGINT;
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS settlement_evidence_digest TEXT;
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS binding_network TEXT;
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS plan_digest TEXT;
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS envelope_digest TEXT;
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS receipt_digest TEXT;
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS bound_operation_index BIGINT;
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS settlement_network TEXT;
ALTER TABLE aegis_reservations ADD COLUMN IF NOT EXISTS settled_at_ms BIGINT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_aegis_evidence_identity
  ON aegis_reservations (settlement_network, hash, settled_operation_index)
  WHERE hash IS NOT NULL AND settled_operation_index IS NOT NULL;
CREATE TABLE IF NOT EXISTS aegis_chain (
  idx BIGINT PRIMARY KEY, prev_hash TEXT NOT NULL UNIQUE,
  hash TEXT NOT NULL UNIQUE, type TEXT NOT NULL,
  payload TEXT NOT NULL, at_ms BIGINT NOT NULL);";

pub struct PgGuardStore {
    client: Client,
}

impl PgGuardStore {
    pub fn connect(url: &str) -> Result<Self, postgres::Error> {
        let mut client = Client::connect(url, NoTls)?;
        // Fast path: schema already complete -> no DDL at all. Running
        // CREATE/ALTER on every connect takes AccessExclusiveLock and
        // deadlocks against concurrent settlement DML (CI 24 Dec 2026).
        if Self::schema_ready(&mut client)? {
            return Ok(Self { client });
        }
        // Serialize schema creation across hosts: concurrent
        // CREATE TABLE IF NOT EXISTS races on pg_type otherwise.
        client.batch_execute(
            "SELECT pg_advisory_lock(hashtextextended('aegis_reservations_schema', 0))",
        )?;
        let created = if Self::schema_ready(&mut client)? {
            Ok(())
        } else {
            client.batch_execute(POSTGRES_SCHEMA_SQL)
        };
        let _ = client.batch_execute(
            "SELECT pg_advisory_unlock(hashtextextended('aegis_reservations_schema', 0))",
        );
        created?;
        Ok(Self { client })
    }

    fn schema_ready(client: &mut Client) -> Result<bool, postgres::Error> {
        let rows = client.query(
            "SELECT count(*) FROM information_schema.columns \
             WHERE table_name='aegis_reservations' AND column_name IN \
             ('reservation_id','sender','idempotency_key','fingerprint','destination', \
              'asset','amount','memo','status','reserved_by','reserved_at_ms', \
              'expires_at_ms','confirmed_similar','hash','settled_ledger', \
              'settled_operation_index','settlement_evidence_digest', \
              'binding_network','plan_digest','envelope_digest','receipt_digest', \
              'bound_operation_index','settlement_network','settled_at_ms')",
            &[],
        )?;
        let n: i64 = rows[0].get(0);
        Ok(n == 24)
    }

    fn purge_expired(client: &mut impl GenericClient, now_ms: i64) -> Result<(), postgres::Error> {
        client.execute(
            "DELETE FROM aegis_reservations WHERE status='reserved' \
             AND expires_at_ms IS NOT NULL AND expires_at_ms <= $1",
            &[&now_ms],
        )?;
        Ok(())
    }

    pub fn check(&mut self, payout: &Payout, now_ms: i64) -> Result<Check, postgres::Error> {
        Self::check_with(&mut self.client, payout, now_ms)
    }

    fn check_with(
        client: &mut impl GenericClient,
        payout: &Payout,
        now_ms: i64,
    ) -> Result<Check, postgres::Error> {
        // Parity with the in-memory guard, fail-closed BEFORE any
        // purge: a malformed payout or negative clock must never
        // reserve, read as allowed, or purge other instances' leases.
        if !payout.is_well_formed() || now_ms < 0 {
            return Ok(Check::Blocked {
                detail: "Malformed payout (empty identity, non-positive/unparsable amount, \
                         empty idempotency key or negative clock); refusing fail-closed."
                    .into(),
            });
        }
        Self::purge_expired(client, now_ms)?;
        if let Some(key) = &payout.idempotency_key {
            let rows = client.query(
                "SELECT status, reserved_by, hash FROM aegis_reservations \
                 WHERE sender=$1 AND idempotency_key=$2",
                &[&payout.sender, key],
            )?;
            return Ok(match rows.first() {
                None => Check::Allowed,
                Some(row) => {
                    let status: String = row.get(0);
                    let reserved_by: String = row.get(1);
                    let hash: Option<String> = row.get(2);
                    Check::Blocked {
                        detail: if status == "settled" {
                            format!(
                                "Already settled (tx {}) under this idempotency key; sending again would double-pay.",
                                hash.as_deref().unwrap_or("?")
                            )
                        } else {
                            format!(
                                "Already reserved by {reserved_by} under this idempotency key; a second send would risk double-pay."
                            )
                        },
                    }
                }
            });
        }
        let fp = payout.fingerprint();
        let rows = client.query(
            "SELECT count(*) FROM aegis_reservations WHERE fingerprint=$1 \
             AND ($2='' OR sender='' OR sender=$2)",
            &[&fp, &payout.sender],
        )?;
        let similar: i64 = rows[0].get(0);
        Ok(if similar == 0 {
            Check::Allowed
        } else {
            Check::NeedsConfirmation {
                similar: similar as usize,
                detail: format!(
                    "No idempotency key: {similar} similar prior payout(s) exist. Operator confirmation required; not hard-blocked."
                ),
            }
        })
    }

    pub fn reserve(
        &mut self,
        payout: &Payout,
        reserved_by: &str,
        confirm_similar: bool,
        ttl_ms: Option<i64>,
        now_ms: i64,
    ) -> Result<ReserveOutcome, postgres::Error> {
        self.reserve_with_binding(payout, reserved_by, confirm_similar, ttl_ms, now_ms, None)
    }

    pub fn reserve_with_binding(
        &mut self,
        payout: &Payout,
        reserved_by: &str,
        confirm_similar: bool,
        ttl_ms: Option<i64>,
        now_ms: i64,
        binding: Option<&ReservationBinding>,
    ) -> Result<ReserveOutcome, postgres::Error> {
        if let Some(b) = binding {
            let hex64 = |v: &Option<String>| {
                v.as_deref()
                    .is_none_or(|h| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit()))
            };
            if b.network
                .as_deref()
                .is_some_and(|n| n != "public" && n != "testnet")
                || !hex64(&b.plan_digest)
                || !hex64(&b.envelope_digest)
                || !hex64(&b.receipt_digest)
                || b.operation_index.is_some_and(|i| i < 0)
            {
                return Ok(ReserveOutcome {
                    reserved: false,
                    reservation_id: None,
                    check: Check::Blocked {
                        detail: "Malformed reservation binding; refusing fail-closed.".into(),
                    },
                });
            }
        }
        // Fail-closed parity with the in-memory guard: an empty
        // operator id, a non-positive TTL (lease born expired, which
        // would silently re-allow duplicates) or an overflowing
        // expiry never reserves.
        let expires_at_ms = match ttl_ms {
            None => None,
            Some(t) if t > 0 => match now_ms.checked_add(t) {
                Some(e) => Some(e),
                None => {
                    return Ok(ReserveOutcome {
                        reserved: false,
                        reservation_id: None,
                        check: Check::Blocked {
                            detail: "Lease expiry overflows the clock; refusing fail-closed."
                                .into(),
                        },
                    })
                }
            },
            Some(_) => {
                return Ok(ReserveOutcome {
                    reserved: false,
                    reservation_id: None,
                    check: Check::Blocked {
                        detail: "Reservation requires a positive TTL.".into(),
                    },
                })
            }
        };
        if reserved_by.trim().is_empty() || now_ms < 0 || !payout.is_well_formed() {
            return Ok(ReserveOutcome {
                reserved: false,
                reservation_id: None,
                check: Check::Blocked {
                    detail: "Reservation requires an operator id, a well-formed payout \
                             and a non-negative clock; refusing fail-closed."
                        .into(),
                },
            });
        }
        // One transaction per reservation. The advisory xact lock
        // serializes check+insert for the hard key AND for no-key
        // similarity (NULL idempotency keys never conflict in UNIQUE,
        // so check-then-insert alone would race). UNIQUE(sender,
        // idempotency_key) remains the hard-key arbiter across hosts.
        let mut tx = self.client.transaction()?;
        let lock_key = match &payout.idempotency_key {
            Some(key) => format!("aegis:key:{}:{key}", payout.sender),
            None => format!("aegis:similar:{}", payout.fingerprint()),
        };
        tx.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
            &[&lock_key],
        )?;
        let check = Self::check_with(&mut tx, payout, now_ms)?;
        let confirmed_similar = matches!(check, Check::NeedsConfirmation { .. });
        match &check {
            Check::Blocked { .. } => {
                tx.commit()?;
                return Ok(ReserveOutcome {
                    reserved: false,
                    reservation_id: None,
                    check,
                });
            }
            Check::NeedsConfirmation { .. } if !confirm_similar => {
                tx.commit()?;
                return Ok(ReserveOutcome {
                    reserved: false,
                    reservation_id: None,
                    check,
                });
            }
            _ => {}
        }
        let rows = tx.query(
            "INSERT INTO aegis_reservations \
               (sender, idempotency_key, fingerprint, destination, asset, amount, memo, \
                status, reserved_by, reserved_at_ms, expires_at_ms, confirmed_similar, \
                binding_network, plan_digest, envelope_digest, receipt_digest, \
                bound_operation_index) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,'reserved',$8,$9,$10,$11,$12,$13,$14,$15,$16) \
             ON CONFLICT (sender, idempotency_key) DO NOTHING \
             RETURNING reservation_id",
            &[
                &payout.sender,
                &payout.idempotency_key,
                &payout.fingerprint(),
                &payout.destination,
                &payout.asset,
                &payout.amount,
                &payout.memo,
                &reserved_by,
                &now_ms,
                &expires_at_ms,
                &confirmed_similar,
                &binding.and_then(|b| b.network.as_ref()),
                &binding.and_then(|b| b.plan_digest.as_ref()),
                &binding.and_then(|b| b.envelope_digest.as_ref()),
                &binding.and_then(|b| b.receipt_digest.as_ref()),
                &binding.and_then(|b| b.operation_index),
            ],
        )?;
        let outcome = match rows.first() {
            Some(row) => ReserveOutcome {
                reserved: true,
                reservation_id: Some(row.get(0)),
                check,
            },
            None => ReserveOutcome {
                reserved: false,
                reservation_id: None,
                check: Check::Blocked {
                    detail: "Lost the reservation race: another host holds this sender + idempotency key.".into(),
                },
            },
        };
        tx.commit()?;
        Ok(outcome)
    }

    /// UNSAFE / TEST-ONLY: settles on a bare hash assertion with no
    /// ledger verification. Never expose as a production settlement
    /// API; production settlement is `mark_settled_verified`.
    pub fn mark_settled_unverified_test_only(
        &mut self,
        reservation_id: &str,
        hash: &str,
    ) -> Result<SettleOutcome, postgres::Error> {
        // Parity with the in-memory guard: an empty hash settles
        // nothing, and a conflicting hash after settlement is
        // rejected, never reported as idempotent success.
        if hash.is_empty() {
            return Ok(SettleOutcome::Rejected);
        }
        let n = self.client.execute(
            "UPDATE aegis_reservations SET status='settled', hash=$2, expires_at_ms=NULL \
             WHERE reservation_id=$1 AND status='reserved'",
            &[&reservation_id, &hash],
        )?;
        if n == 1 {
            return Ok(SettleOutcome::Settled);
        }
        let rows = self.client.query(
            "SELECT status, hash FROM aegis_reservations WHERE reservation_id=$1",
            &[&reservation_id],
        )?;
        Ok(match rows.first() {
            None => SettleOutcome::Unknown,
            Some(row) => {
                let stored: Option<String> = row.get(1);
                if stored.as_deref() == Some(hash) {
                    SettleOutcome::AlreadySettled
                } else {
                    SettleOutcome::Rejected
                }
            }
        })
    }

    /// Verified PostgreSQL settlement (final hardening): the ONLY
    /// production settlement path. One atomic transaction locks the
    /// reservation row (SELECT ... FOR UPDATE, serializing concurrent
    /// settlement and settlement-vs-release), verifies structured
    /// ledger evidence against the reservation's own payout — success,
    /// expected hash, sender, destination, asset, amount, memo and
    /// (when bound) operation index — and only then transitions state.
    /// Missing, ambiguous, mismatched or unsuccessful evidence is
    /// rejected with the reservation left reserved. Duplicate
    /// settlement with the same proven evidence is idempotent;
    /// conflicting evidence after settlement is rejected.
    pub fn mark_settled_verified(
        &mut self,
        reservation_id: &str,
        expected_hash: &str,
        tx: &LedgerTransaction,
        expected_operation_index: Option<usize>,
    ) -> Result<Result<SettleOutcome, SettlementProof>, postgres::Error> {
        self.settle_verified_core(
            reservation_id,
            expected_hash,
            tx,
            expected_operation_index,
            None,
        )
    }

    /// Production settlement from structured ledger evidence
    /// (Fase 2): network binding, 64-hex hash, freshness,
    /// completeness and memo type are validated in addition to the
    /// operation match; expired leases refuse; the evidence identity
    /// unique index makes one ledger operation settle at most one
    /// reservation; settled_at_ms + evidence digest are stored.
    pub fn mark_settled_verified_evidence(
        &mut self,
        reservation_id: &str,
        evidence: &LedgerEvidence,
        now_ms: i64,
    ) -> Result<Result<SettleOutcome, SettlementProof>, postgres::Error> {
        self.settle_verified_core(
            reservation_id,
            &evidence.tx.hash.clone(),
            &evidence.tx,
            evidence.operation_index,
            Some((evidence, now_ms)),
        )
    }

    fn settle_verified_core(
        &mut self,
        reservation_id: &str,
        expected_hash: &str,
        tx: &LedgerTransaction,
        expected_operation_index: Option<usize>,
        evidence: Option<(&LedgerEvidence, i64)>,
    ) -> Result<Result<SettleOutcome, SettlementProof>, postgres::Error> {
        if expected_hash.is_empty() || expected_hash != tx.hash {
            return Ok(Err(SettlementProof::HashMismatch {
                expected: expected_hash.into(),
                actual: tx.hash.clone(),
            }));
        }
        let mut db_tx = self.client.transaction()?;
        let rows = db_tx.query(
            "SELECT sender, destination, asset, amount, memo, idempotency_key, \
                    status, hash, settled_operation_index, binding_network, \
                    bound_operation_index, expires_at_ms, settlement_network \
             FROM aegis_reservations WHERE reservation_id=$1 FOR UPDATE",
            &[&reservation_id],
        )?;
        let Some(row) = rows.first() else {
            db_tx.commit()?;
            return Ok(Ok(SettleOutcome::Unknown));
        };
        let payout = Payout {
            sender: row.get(0),
            destination: row.get(1),
            asset: row.get(2),
            amount: row.get(3),
            memo: row.get(4),
            idempotency_key: row.get(5),
        };
        let status: String = row.get(6);
        let stored_hash: Option<String> = row.get(7);
        let stored_operation: Option<i64> = row.get(8);
        let binding_network: Option<String> = row.get(9);
        let bound_operation: Option<i64> = row.get(10);
        let expires_at_ms: Option<i64> = row.get(11);
        let stored_network: Option<String> = row.get(12);
        // Bound operation index wins; a conflicting claimed index is
        // ambiguous evidence and proves nothing.
        let operation_index = match (bound_operation, expected_operation_index) {
            (Some(bound), Some(claimed)) if bound != claimed as i64 => {
                return Ok(Err(SettlementProof::Malformed {
                    detail: "evidence operation index differs from reservation binding".into(),
                }));
            }
            (Some(bound), _) => Some(bound as usize),
            (None, claimed) => claimed,
        };
        if let Some((ev, now_ms)) = evidence {
            if let Err(proof) =
                validate_evidence_context(&payout, ev, binding_network.as_deref(), now_ms)
            {
                return Ok(Err(proof));
            }
            if status == "reserved" && expires_at_ms.is_some_and(|e| e <= now_ms) {
                return Ok(Err(SettlementProof::Malformed {
                    detail: "reservation lease expired before settlement; manual review".into(),
                }));
            }
        }
        let proof = match operation_index {
            Some(index) => verify_settlement_at(&payout, tx, index),
            None => verify_settlement(&payout, tx),
        };
        let SettlementProof::Proven {
            hash,
            ledger,
            operation_index,
        } = proof
        else {
            return Ok(Err(proof));
        };
        let network: String = evidence
            .map(|(ev, _)| ev.network.clone())
            .or_else(|| binding_network.clone())
            .unwrap_or_else(|| "unspecified".into());
        if status == "settled" {
            db_tx.commit()?;
            let same = stored_hash.as_deref() == Some(hash.as_str())
                && stored_operation == Some(operation_index as i64)
                && stored_network
                    .as_deref()
                    .is_none_or(|n| n == network || n == "unspecified");
            return Ok(if same {
                Ok(SettleOutcome::AlreadySettled)
            } else {
                Err(SettlementProof::HashMismatch {
                    expected: stored_hash.unwrap_or_default(),
                    actual: hash,
                })
            });
        }
        let settled_at_ms: Option<i64> = evidence.map(|(_, now_ms)| now_ms);
        let evidence_digest = sha256_hex(
            format!(
                "{reservation_id}|{}|{}|{}|{}|{}|{}|{network}|{hash}|{ledger}|{operation_index}",
                payout.sender,
                payout.destination,
                payout.asset,
                payout.amount,
                payout.memo,
                payout.idempotency_key.as_deref().unwrap_or("")
            )
            .as_bytes(),
        );
        let updated = db_tx.execute(
            "UPDATE aegis_reservations SET status='settled', hash=$2, \
                    settled_ledger=$3, settled_operation_index=$4, \
                    settlement_evidence_digest=$5, settlement_network=$6, \
                    settled_at_ms=$7, expires_at_ms=NULL \
             WHERE reservation_id=$1 AND status='reserved'",
            &[
                &reservation_id,
                &hash,
                &ledger,
                &(operation_index as i64),
                &evidence_digest,
                &network,
                &settled_at_ms,
            ],
        );
        let n = match updated {
            Ok(n) => n,
            Err(e) if e.code() == Some(&postgres::error::SqlState::UNIQUE_VIOLATION) => {
                // Evidence identity already settled another reservation.
                return Ok(Err(SettlementProof::EvidenceReused {
                    hash,
                    operation_index,
                }));
            }
            Err(e) => return Err(e),
        };
        db_tx.commit()?;
        Ok(Ok(if n == 1 {
            SettleOutcome::Settled
        } else {
            SettleOutcome::AlreadySettled
        }))
    }

    /// Backend pid of this connection (connection-interruption tests
    /// terminate it from another client and assert fail-closed).
    pub fn backend_pid(&mut self) -> Result<i32, postgres::Error> {
        let rows = self.client.query("SELECT pg_backend_pid()", &[])?;
        Ok(rows[0].get(0))
    }

    /// Terminate another backend (test/operator resilience probe).
    pub fn terminate_backend(&mut self, pid: i32) -> Result<bool, postgres::Error> {
        let rows = self
            .client
            .query("SELECT pg_terminate_backend($1)", &[&pid])?;
        Ok(rows[0].get(0))
    }

    /// Insert a reservation inside a transaction and roll it back.
    /// Proves a rolled-back reservation leaves no residue: the same
    /// sender+key can reserve cleanly afterwards.
    #[doc(hidden)]
    pub fn transaction_rollback_probe(
        &mut self,
        payout: &Payout,
        now_ms: i64,
    ) -> Result<(), postgres::Error> {
        let mut tx = self.client.transaction()?;
        tx.execute(
            "INSERT INTO aegis_reservations \
               (sender, idempotency_key, fingerprint, destination, asset, amount, memo, \
                status, reserved_by, reserved_at_ms) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,'reserved','rollback-probe',$8)",
            &[
                &payout.sender,
                &payout.idempotency_key,
                &payout.fingerprint(),
                &payout.destination,
                &payout.asset,
                &payout.amount,
                &payout.memo,
                &now_ms,
            ],
        )?;
        tx.rollback()
    }

    pub fn release(&mut self, reservation_id: &str) -> Result<ReleaseOutcome, postgres::Error> {
        let n = self.client.execute(
            "DELETE FROM aegis_reservations WHERE reservation_id=$1 AND status='reserved'",
            &[&reservation_id],
        )?;
        if n == 1 {
            return Ok(ReleaseOutcome::Released);
        }
        let rows = self.client.query(
            "SELECT status FROM aegis_reservations WHERE reservation_id=$1",
            &[&reservation_id],
        )?;
        Ok(match rows.first() {
            None => ReleaseOutcome::Unknown,
            Some(_) => ReleaseOutcome::Settled,
        })
    }

    pub fn holds(
        &mut self,
        reservation_id: &str,
        payout: &Payout,
    ) -> Result<bool, postgres::Error> {
        self.holds_inner(reservation_id, payout, None)
    }

    /// Expiry-aware binding (parity with the in-memory guard): an
    /// expired lease no longer holds the payout at the final gate,
    /// even if no purge has run yet. The gate must call this with a
    /// real clock; `holds` above is binding-only legacy behaviour.
    pub fn holds_at(
        &mut self,
        reservation_id: &str,
        payout: &Payout,
        now_ms: i64,
    ) -> Result<bool, postgres::Error> {
        if now_ms < 0 {
            return Ok(false);
        }
        self.holds_inner(reservation_id, payout, Some(now_ms))
    }

    fn holds_inner(
        &mut self,
        reservation_id: &str,
        payout: &Payout,
        now_ms: Option<i64>,
    ) -> Result<bool, postgres::Error> {
        if !payout.is_well_formed() {
            return Ok(false);
        }
        let rows = self.client.query(
            "SELECT sender, destination, asset, amount, memo, idempotency_key, \
                    status, expires_at_ms \
             FROM aegis_reservations WHERE reservation_id=$1",
            &[&reservation_id],
        )?;
        let Some(row) = rows.first() else {
            return Ok(false);
        };
        // Same binding as the in-memory guard: exact sender/
        // destination/memo/key, asset normalized (native == XLM),
        // amount compared in stroops ("5" binds "5.0000000"), never
        // a malformed amount matching another malformed amount.
        let sender: String = row.get(0);
        let destination: String = row.get(1);
        let asset: String = row.get(2);
        let amount: String = row.get(3);
        let memo: String = row.get(4);
        let key: Option<String> = row.get(5);
        let status: String = row.get(6);
        let expires_at_ms: Option<i64> = row.get(7);
        let stroops = parse_stroops(&payout.amount);
        Ok(status == "reserved"
            && now_ms.is_none_or(|now| expires_at_ms.is_none_or(|e| e > now))
            && sender == payout.sender
            && destination == payout.destination
            && normalize_asset(&asset) == normalize_asset(&payout.asset)
            && stroops.is_some_and(|a| a > 0)
            && stroops == parse_stroops(&amount)
            && memo == payout.memo
            && key == payout.idempotency_key)
    }

    /// Read-only operator/test probe: rows held for one hard
    /// identity. Race and crash-recovery tests assert this is
    /// exactly 0 or 1, never more.
    #[doc(hidden)]
    pub fn reservation_count_for_key(
        &mut self,
        sender: &str,
        idempotency_key: &str,
    ) -> Result<i64, postgres::Error> {
        let rows = self.client.query(
            "SELECT count(*) FROM aegis_reservations \
             WHERE sender=$1 AND idempotency_key=$2",
            &[&sender, &idempotency_key],
        )?;
        Ok(rows[0].get(0))
    }

    /// TEST-ONLY crash probe: insert a reservation inside a
    /// transaction, signal `ready`, then hold the transaction open.
    /// The integration test kills this process mid-hold; PostgreSQL
    /// must roll the uncommitted reservation back with no residue
    /// and no leaked advisory/row locks. Never a production API.
    #[doc(hidden)]
    pub fn crash_probe_hold_uncommitted_reserve(
        &mut self,
        payout: &Payout,
        now_ms: i64,
        hold_ms: u64,
        ready: impl FnOnce(),
    ) -> Result<(), postgres::Error> {
        let mut tx = self.client.transaction()?;
        tx.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
            &[&format!(
                "aegis:key:{}:{}",
                payout.sender,
                payout.idempotency_key.as_deref().unwrap_or("")
            )],
        )?;
        tx.execute(
            "INSERT INTO aegis_reservations \
               (sender, idempotency_key, fingerprint, destination, asset, amount, memo, \
                status, reserved_by, reserved_at_ms) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,'reserved','crash-probe',$8)",
            &[
                &payout.sender,
                &payout.idempotency_key,
                &payout.fingerprint(),
                &payout.destination,
                &payout.asset,
                &payout.amount,
                &payout.memo,
                &now_ms,
            ],
        )?;
        ready();
        std::thread::sleep(std::time::Duration::from_millis(hold_ms));
        tx.rollback()
    }

    /// TEST-ONLY crash probe: transition a reservation to settled
    /// inside a transaction, signal `ready`, hold it open. Killed
    /// mid-hold, the reservation must remain reserved. Never a
    /// production settlement API (see `mark_settled_verified`).
    #[doc(hidden)]
    pub fn crash_probe_hold_uncommitted_settlement(
        &mut self,
        reservation_id: &str,
        hash: &str,
        hold_ms: u64,
        ready: impl FnOnce(),
    ) -> Result<(), postgres::Error> {
        let mut tx = self.client.transaction()?;
        tx.execute(
            "UPDATE aegis_reservations SET status='settled', hash=$2, expires_at_ms=NULL \
             WHERE reservation_id=$1 AND status='reserved'",
            &[&reservation_id, &hash],
        )?;
        ready();
        std::thread::sleep(std::time::Duration::from_millis(hold_ms));
        tx.rollback()
    }

    /// TEST-ONLY crash probe: delete (release) a reservation inside
    /// a transaction, signal `ready`, hold it open. Killed
    /// mid-hold, the reservation must remain reserved.
    #[doc(hidden)]
    pub fn crash_probe_hold_uncommitted_release(
        &mut self,
        reservation_id: &str,
        hold_ms: u64,
        ready: impl FnOnce(),
    ) -> Result<(), postgres::Error> {
        let mut tx = self.client.transaction()?;
        tx.execute(
            "DELETE FROM aegis_reservations WHERE reservation_id=$1 AND status='reserved'",
            &[&reservation_id],
        )?;
        ready();
        std::thread::sleep(std::time::Duration::from_millis(hold_ms));
        tx.rollback()
    }

    /// P0-C: append to the fork-proof hash chain. Advisory xact lock
    /// serializes writers; UNIQUE(prev_hash) makes a fork impossible
    /// even if locking were bypassed (loser conflicts, must retry on
    /// the new head). Payload is a canonical-JSON string.
    pub fn append_chain(
        &mut self,
        entry_type: &str,
        payload_canonical_json: &str,
        at_ms: i64,
    ) -> Result<(i64, String), postgres::Error> {
        let mut tx = self.client.transaction()?;
        tx.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended('aegis_chain', 0))",
            &[],
        )?;
        let rows = tx.query(
            "SELECT idx, hash FROM aegis_chain ORDER BY idx DESC LIMIT 1",
            &[],
        )?;
        let (idx, prev) = if rows.is_empty() {
            (0i64, crate::assurance::GENESIS_HASH.to_string())
        } else {
            (rows[0].get::<_, i64>(0) + 1, rows[0].get::<_, String>(1))
        };
        let hash = crate::assurance::chain_entry_hash(
            idx,
            &prev,
            entry_type,
            &crate::assurance::Json::Str(payload_canonical_json.to_string()),
            at_ms,
            None,
        );
        tx.execute(
            "INSERT INTO aegis_chain (idx,prev_hash,hash,type,payload,at_ms) \
             VALUES ($1,$2,$3,$4,$5,$6)",
            &[
                &idx,
                &prev,
                &hash,
                &entry_type,
                &payload_canonical_json,
                &at_ms,
            ],
        )?;
        tx.commit()?;
        Ok((idx, hash))
    }

    /// Verify chain continuity in index order; returns entry count.
    pub fn verify_chain(&mut self) -> Result<i64, String> {
        let rows = self
            .client
            .query(
                "SELECT idx, prev_hash, hash, type, payload, at_ms \
             FROM aegis_chain ORDER BY idx",
                &[],
            )
            .map_err(|e| e.to_string())?;
        let mut prev = crate::assurance::GENESIS_HASH.to_string();
        for (i, r) in rows.iter().enumerate() {
            let idx: i64 = r.get(0);
            if idx != i as i64 {
                return Err(format!("index gap at {i}"));
            }
            let prev_hash: String = r.get(1);
            if prev_hash != prev {
                return Err(format!("fork/reorder at {i}"));
            }
            let hash: String = r.get(2);
            let recomputed = crate::assurance::chain_entry_hash(
                idx,
                &prev_hash,
                &r.get::<_, String>(3),
                &crate::assurance::Json::Str(r.get::<_, String>(4)),
                r.get::<_, i64>(5),
                None,
            );
            if hash != recomputed {
                return Err(format!("tamper at {i}"));
            }
            prev = hash;
        }
        Ok(rows.len() as i64)
    }
}
