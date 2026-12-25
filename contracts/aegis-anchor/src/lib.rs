//! Stellar Praesidium Continuous Evidence Registry (Soroban).
//!
//! Anchors 32-byte evidence hashes (e.g. successive heads of a Praesidium
//! evidence hash-chain) together with a network context label, so anyone
//! can later prove that an exact hash was committed on-chain at a given
//! ledger by the then-authorized authorizer. The contract stores no
//! evidence itself and makes no claim about the evidence contents — it is
//! a timestamped, first-write-wins, append-only commitment registry.
//!
//! Roles (v2):
//! - **Admin** — governs authorization: rotates the authorizer
//!   (`rotate_authorizer`) and can hand over the admin role itself
//!   (`transfer_admin`). The admin cannot anchor unless it is also the
//!   current authorizer.
//! - **Authorizer** (legacy name: *submitter*) — the single address allowed
//!   to append evidence entries (`anchor`). It cannot rotate itself or
//!   anyone else; rotation is an admin act, so a compromised or retired
//!   authorizer key cannot entrench itself.
//!
//! At construction the single `submitter` argument becomes BOTH the first
//! admin and the first authorizer (identical to v1 behaviour); the admin
//! can then rotate the authorizer to a separate operational key while
//! keeping governance on the admin key. Appending continues across
//! rotations: indexes are monotonic for the life of the registry and are
//! never reused or reset.
//!
//! Rules:
//! - Only the current authorizer may anchor, and it must authorize the
//!   call (`require_auth`). Anyone else — including a former authorizer
//!   after rotation, and the admin when it is not the authorizer — is
//!   rejected with `Unauthorized`.
//! - An evidence hash can be anchored exactly once, by anyone, ever:
//!   duplicates/replays are rejected with `AlreadyAnchored`, so an
//!   existing record can never be overwritten or re-attributed, including
//!   after an authorizer rotation.
//! - The all-zero hash is rejected as invalid.
//! - All reads (`get`, `get_by_index`, `has`, `count`, `admin`,
//!   `authorizer`, `submitter`, `version`) are public: no authorization
//!   is required, so any third party can verify the registry.
//!
//! Backward compatibility with v1 (the previously deployed anchor):
//! - Constructor signature is unchanged: `__constructor(submitter)`.
//! - `anchor`, `get`, `has`, `count`, `submitter` keep their signatures,
//!   the `AnchorRecord` shape, the `("anchor", evidence_hash)` event, and
//!   error codes 1 (`Unauthorized`), 2 (`AlreadyAnchored`), 3
//!   (`InvalidHash`). Existing v1 clients and records decode unchanged.
//! - `set_submitter(current, new_submitter)` is retained wire-compatibly
//!   and still emits the legacy `("rotate",)` event, but its authority is
//!   deliberately narrowed: `current` must now be the **admin**, not
//!   merely the current authorizer. In a v1-style deployment where admin
//!   and authorizer are still the same address this is indistinguishable
//!   from v1; after the roles are split, a non-admin authorizer can no
//!   longer rotate authorization (that was the v1 weakness v2 removes).
//! - v2 additions are purely additive: `admin`, `authorizer`,
//!   `rotate_authorizer`, `transfer_admin`, `get_by_index`, `version`,
//!   and the `rotate_authorizer` / `transfer_admin` events.
//! - Note: v2 is a new contract deployment, not an in-place upgrade of
//!   the v1 instance; v1 records stay readable on the v1 contract.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env,
    Symbol,
};

/// ~30 days of ledgers (5s/ledger), extended on every write/read touch.
const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 518_400;

/// Registry interface version returned by `version()`.
const VERSION: u32 = 2;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// Caller is not authorized for this action (not the current
    /// authorizer for `anchor`; not the admin for rotation/transfer).
    Unauthorized = 1,
    /// This evidence hash is already anchored; records are immutable.
    AlreadyAnchored = 2,
    /// The all-zero hash is not a valid evidence hash.
    InvalidHash = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnchorRecord {
    pub evidence_hash: BytesN<32>,
    /// Network context the evidence belongs to, e.g. `testnet`.
    pub network: Symbol,
    /// Authorizer that appended this entry (legacy field name).
    pub submitter: Address,
    /// 0-based sequence number of this anchor in the registry.
    pub index: u64,
    pub ledger: u32,
    pub timestamp: u64,
}

/// Emitted on every successful anchor. Topics: ("anchor", evidence_hash);
/// data map: {submitter, network, index}. (Unchanged from v1.)
#[contractevent(topics = ["anchor"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Anchored {
    #[topic]
    pub evidence_hash: BytesN<32>,
    pub submitter: Address,
    pub network: Symbol,
    pub index: u64,
}

/// Legacy v1 rotation event, still emitted by `set_submitter`.
/// Topics: ("rotate",); data map: {current, new_submitter}.
#[contractevent(topics = ["rotate"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubmitterRotated {
    pub current: Address,
    pub new_submitter: Address,
}

/// Emitted when the admin rotates the authorizer.
/// Topics: ("rotate_authorizer",);
/// data map: {admin, previous_authorizer, new_authorizer}.
#[contractevent(topics = ["rotate_authorizer"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorizerRotated {
    pub admin: Address,
    pub previous_authorizer: Address,
    pub new_authorizer: Address,
}

/// Emitted when the admin role itself is handed over.
/// Topics: ("transfer_admin",); data map: {previous_admin, new_admin}.
#[contractevent(topics = ["transfer_admin"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferred {
    pub previous_admin: Address,
    pub new_admin: Address,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    /// Current authorizer (legacy key name; v1 storage compatible).
    Submitter,
    Count,
    Record(BytesN<32>),
    /// Admin governing authorization rotation (v2 addition).
    Admin,
    /// index -> evidence_hash, for public enumeration (v2 addition).
    Index(u64),
}

#[contract]
pub struct AegisAnchor;

#[contractimpl]
impl AegisAnchor {
    /// Sets the initial admin AND initial authorizer to `submitter`
    /// (v1-compatible constructor). Split the roles afterwards with
    /// `rotate_authorizer` (authorizer moves, admin stays) and/or
    /// `transfer_admin` (admin moves, authorizer stays).
    pub fn __constructor(env: Env, submitter: Address) {
        env.storage()
            .instance()
            .set(&DataKey::Submitter, &submitter);
        env.storage().instance().set(&DataKey::Admin, &submitter);
        env.storage().instance().set(&DataKey::Count, &0u64);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Append `evidence_hash` under `network` context. Returns the stored
    /// record. Only the current authorizer, authorizing the call, may
    /// append; rejects unauthorized callers (including former
    /// authorizers), the zero hash, and duplicate/replayed hashes.
    pub fn anchor(
        env: Env,
        submitter: Address,
        evidence_hash: BytesN<32>,
        network: Symbol,
    ) -> Result<AnchorRecord, Error> {
        submitter.require_auth();
        if submitter != Self::authorizer(env.clone()) {
            return Err(Error::Unauthorized);
        }
        if evidence_hash.to_array() == [0u8; 32] {
            return Err(Error::InvalidHash);
        }
        let key = DataKey::Record(evidence_hash.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyAnchored);
        }

        let index: u64 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
        let record = AnchorRecord {
            evidence_hash: evidence_hash.clone(),
            network: network.clone(),
            submitter: submitter.clone(),
            index,
            ledger: env.ledger().sequence(),
            timestamp: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&key, &record);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        // Public enumeration: index -> hash, so verifiers can walk the
        // whole registry in append order without trusting an indexer.
        let index_key = DataKey::Index(index);
        env.storage().persistent().set(&index_key, &evidence_hash);
        env.storage()
            .persistent()
            .extend_ttl(&index_key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::Count, &(index + 1));
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        Anchored {
            evidence_hash,
            submitter,
            network,
            index,
        }
        .publish(&env);
        Ok(record)
    }

    /// Rotate the authorizer. Only the admin, authorizing the call, may
    /// do this. The previous authorizer immediately loses the right to
    /// append; existing records and the append index are unaffected.
    /// Rotating to the current authorizer is allowed (idempotent, still
    /// emits the event) so operational runbooks can re-assert state.
    pub fn rotate_authorizer(
        env: Env,
        admin: Address,
        new_authorizer: Address,
    ) -> Result<(), Error> {
        admin.require_auth();
        if admin != Self::admin(env.clone()) {
            return Err(Error::Unauthorized);
        }
        let previous_authorizer = Self::authorizer(env.clone());
        env.storage()
            .instance()
            .set(&DataKey::Submitter, &new_authorizer);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        AuthorizerRotated {
            admin,
            previous_authorizer,
            new_authorizer,
        }
        .publish(&env);
        Ok(())
    }

    /// Hand the admin role to `new_admin`. Only the current admin,
    /// authorizing the call, may do this. The authorizer is unchanged.
    pub fn transfer_admin(env: Env, admin: Address, new_admin: Address) -> Result<(), Error> {
        admin.require_auth();
        if admin != Self::admin(env.clone()) {
            return Err(Error::Unauthorized);
        }
        env.storage().instance().set(&DataKey::Admin, &new_admin);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        AdminTransferred {
            previous_admin: admin,
            new_admin,
        }
        .publish(&env);
        Ok(())
    }

    /// Legacy v1 rotation entry point, retained wire-compatibly.
    /// `current` must now be the admin (see module docs): in a v1-style
    /// deployment where admin == authorizer this behaves exactly as v1.
    pub fn set_submitter(env: Env, current: Address, new_submitter: Address) -> Result<(), Error> {
        current.require_auth();
        if current != Self::admin(env.clone()) {
            return Err(Error::Unauthorized);
        }
        env.storage()
            .instance()
            .set(&DataKey::Submitter, &new_submitter);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        SubmitterRotated {
            current,
            new_submitter,
        }
        .publish(&env);
        Ok(())
    }

    /// The admin governing authorization rotation. Public read.
    pub fn admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("contract not initialized")
    }

    /// The current authorizer allowed to append evidence. Public read.
    pub fn authorizer(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Submitter)
            .expect("contract not initialized")
    }

    /// Legacy v1 name for `authorizer()`. Public read.
    pub fn submitter(env: Env) -> Address {
        Self::authorizer(env)
    }

    /// Registry interface version (2 = Continuous Evidence Registry).
    pub fn version(_env: Env) -> u32 {
        VERSION
    }

    /// Look up an anchored record by evidence hash. Public read.
    pub fn get(env: Env, evidence_hash: BytesN<32>) -> Option<AnchorRecord> {
        let key = DataKey::Record(evidence_hash);
        let record = env.storage().persistent().get(&key);
        if record.is_some() {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
        record
    }

    /// Look up a record by its append index (0-based, monotonic across
    /// authorizer rotations). `None` past the end of the registry.
    /// Public read; together with `count()` this lets anyone enumerate
    /// and verify the full registry in order.
    pub fn get_by_index(env: Env, index: u64) -> Option<AnchorRecord> {
        let index_key = DataKey::Index(index);
        let evidence_hash: BytesN<32> = env.storage().persistent().get(&index_key)?;
        env.storage()
            .persistent()
            .extend_ttl(&index_key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Self::get(env, evidence_hash)
    }

    /// Whether this evidence hash has been anchored. Public read.
    pub fn has(env: Env, evidence_hash: BytesN<32>) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::Record(evidence_hash))
    }

    /// Total number of entries appended to the registry. Public read.
    pub fn count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
    use soroban_sdk::{IntoVal, TryFromVal};

    /// `admin` starts as both admin and authorizer (v1-style setup).
    fn setup() -> (Env, Address, AegisAnchorClient<'static>) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let contract_id = env.register(AegisAnchor, (admin.clone(),));
        let client = AegisAnchorClient::new(&env, &contract_id);
        (env, admin, client)
    }

    fn hash(env: &Env, byte: u8) -> BytesN<32> {
        BytesN::from_array(env, &[byte; 32])
    }

    #[test]
    fn anchor_get_count_and_event() {
        let (env, submitter, client) = setup();
        env.ledger().set_sequence_number(4242);
        env.ledger().set_timestamp(1_800_000_000);
        let h = hash(&env, 0xAB);

        assert_eq!(client.count(), 0);
        assert!(!client.has(&h));
        assert_eq!(client.get(&h), None);
        assert_eq!(client.submitter(), submitter);
        assert_eq!(client.authorizer(), submitter);
        assert_eq!(client.admin(), submitter);
        assert_eq!(client.version(), 2);

        let record = client.anchor(&submitter, &h, &Symbol::new(&env, "testnet"));
        // events().all() reflects the most recent invocation; capture now.
        let emitted = env
            .events()
            .all()
            .filter_by_contract(&client.address)
            .events()
            .to_vec();
        assert_eq!(record.evidence_hash, h);
        assert_eq!(record.network, Symbol::new(&env, "testnet"));
        assert_eq!(record.submitter, submitter);
        assert_eq!(record.index, 0);
        assert_eq!(record.ledger, 4242);
        assert_eq!(record.timestamp, 1_800_000_000);

        assert_eq!(client.count(), 1);
        assert!(client.has(&h));
        assert_eq!(client.get(&h), Some(record.clone()));
        assert_eq!(client.get_by_index(&0), Some(record));
        assert_eq!(client.get_by_index(&1), None);

        // Exactly one anchor event, topics ("anchor", hash).
        let events = &emitted;
        assert_eq!(events.len(), 1);
        let soroban_sdk::xdr::ContractEventBody::V0(body) = &events[0].body;
        assert_eq!(body.topics.len(), 2);
        assert_eq!(
            body.topics[0],
            soroban_sdk::xdr::ScVal::Symbol("anchor".try_into().unwrap())
        );
        match &body.topics[1] {
            soroban_sdk::xdr::ScVal::Bytes(b) => assert_eq!(b.as_slice(), &h.to_array()),
            other => panic!("expected bytes topic, got {other:?}"),
        }
    }

    #[test]
    fn duplicate_anchor_is_rejected_and_record_unchanged() {
        let (env, submitter, client) = setup();
        let h = hash(&env, 0x01);
        let first = client.anchor(&submitter, &h, &Symbol::new(&env, "testnet"));

        // Even with a different network label the same hash cannot re-anchor.
        let err = client.try_anchor(&submitter, &h, &Symbol::new(&env, "mainnet"));
        assert_eq!(err, Err(Ok(Error::AlreadyAnchored)));
        assert_eq!(client.count(), 1);
        assert_eq!(client.get(&h), Some(first));
    }

    #[test]
    fn unauthorized_submitter_is_rejected() {
        let (env, _submitter, client) = setup();
        let stranger = Address::generate(&env);
        let err = client.try_anchor(&stranger, &hash(&env, 0x02), &Symbol::new(&env, "testnet"));
        assert_eq!(err, Err(Ok(Error::Unauthorized)));
        assert_eq!(client.count(), 0);
    }

    #[test]
    fn anchor_without_authorization_fails() {
        // No mock_all_auths: require_auth must actually gate the call.
        let env = Env::default();
        let submitter = Address::generate(&env);
        let contract_id = env.register(AegisAnchor, (submitter.clone(),));
        let client = AegisAnchorClient::new(&env, &contract_id);
        let err = client.try_anchor(&submitter, &hash(&env, 0x03), &Symbol::new(&env, "testnet"));
        assert!(err.is_err());
        assert_eq!(client.count(), 0);
    }

    #[test]
    fn zero_hash_is_rejected() {
        let (env, submitter, client) = setup();
        let err = client.try_anchor(&submitter, &hash(&env, 0x00), &Symbol::new(&env, "testnet"));
        assert_eq!(err, Err(Ok(Error::InvalidHash)));
        assert_eq!(client.count(), 0);
    }

    #[test]
    fn distinct_hashes_get_sequential_indexes() {
        let (env, submitter, client) = setup();
        let a = client.anchor(&submitter, &hash(&env, 0x0A), &Symbol::new(&env, "testnet"));
        let b = client.anchor(&submitter, &hash(&env, 0x0B), &Symbol::new(&env, "testnet"));
        assert_eq!((a.index, b.index), (0, 1));
        assert_eq!(client.count(), 2);
        assert_eq!(client.get_by_index(&0), Some(a));
        assert_eq!(client.get_by_index(&1), Some(b));
        assert_eq!(client.get_by_index(&2), None);
    }

    #[test]
    fn submitter_rotation_moves_authorization() {
        // Legacy v1 entry point: admin == authorizer, behaves as v1.
        let (env, submitter, client) = setup();
        let next = Address::generate(&env);

        // A stranger cannot rotate.
        let stranger = Address::generate(&env);
        assert_eq!(
            client.try_set_submitter(&stranger, &next),
            Err(Ok(Error::Unauthorized))
        );

        client.set_submitter(&submitter, &next);
        assert_eq!(client.submitter(), next);
        assert_eq!(client.authorizer(), next);
        // Admin did not move with the authorizer.
        assert_eq!(client.admin(), submitter);

        // Old submitter can no longer anchor; the new one can.
        assert_eq!(
            client.try_anchor(&submitter, &hash(&env, 0x0C), &Symbol::new(&env, "testnet")),
            Err(Ok(Error::Unauthorized))
        );
        let record = client.anchor(&next, &hash(&env, 0x0C), &Symbol::new(&env, "testnet"));
        assert_eq!(record.submitter, next);
        assert_eq!(client.count(), 1);
    }

    #[test]
    fn admin_rotates_authorizer_and_registry_appends_continuously() {
        let (env, admin, client) = setup();
        let authorizer2 = Address::generate(&env);
        let h1 = hash(&env, 0x21);
        let h2 = hash(&env, 0x22);

        // Entry 0 appended by the initial authorizer (= admin).
        let first = client.anchor(&admin, &h1, &Symbol::new(&env, "testnet"));
        assert_eq!(first.index, 0);

        // Admin rotates the authorizer to a separate operational key.
        client.rotate_authorizer(&admin, &authorizer2);
        let emitted = env
            .events()
            .all()
            .filter_by_contract(&client.address)
            .events()
            .to_vec();
        assert_eq!(emitted.len(), 1);
        let soroban_sdk::xdr::ContractEventBody::V0(body) = &emitted[0].body;
        assert_eq!(
            body.topics[0],
            soroban_sdk::xdr::ScVal::Symbol("rotate_authorizer".try_into().unwrap())
        );
        assert_eq!(client.admin(), admin);
        assert_eq!(client.authorizer(), authorizer2);
        assert_eq!(client.submitter(), authorizer2);

        // Old authorizer (now admin-only) is rejected, even for a fresh hash.
        assert_eq!(
            client.try_anchor(&admin, &h2, &Symbol::new(&env, "testnet")),
            Err(Ok(Error::Unauthorized))
        );
        // Replay of the pre-rotation entry is rejected for everyone.
        assert_eq!(
            client.try_anchor(&authorizer2, &h1, &Symbol::new(&env, "testnet")),
            Err(Ok(Error::AlreadyAnchored))
        );
        assert_eq!(
            client.try_anchor(&admin, &h1, &Symbol::new(&env, "testnet")),
            Err(Ok(Error::Unauthorized))
        );

        // New authorizer appends entry 1; indexes continue across rotation.
        let second = client.anchor(&authorizer2, &h2, &Symbol::new(&env, "testnet"));
        assert_eq!(second.index, 1);
        assert_eq!(second.submitter, authorizer2);
        assert_eq!(client.count(), 2);

        // Public enumeration in append order; records are unchanged.
        assert_eq!(client.get_by_index(&0), Some(first.clone()));
        assert_eq!(client.get_by_index(&1), Some(second));
        assert_eq!(client.get_by_index(&2), None);
        assert_eq!(client.get(&h1), Some(first));

        // Duplicate of the post-rotation entry is also rejected.
        assert_eq!(
            client.try_anchor(&authorizer2, &h2, &Symbol::new(&env, "testnet")),
            Err(Ok(Error::AlreadyAnchored))
        );
        assert_eq!(client.count(), 2);
    }

    #[test]
    fn non_admin_cannot_rotate_transfer_or_use_legacy_rotation() {
        let (env, admin, client) = setup();
        let authorizer = Address::generate(&env);
        let stranger = Address::generate(&env);
        client.rotate_authorizer(&admin, &authorizer);

        // The authorizer cannot rotate itself or anyone else (v1 weakness).
        assert_eq!(
            client.try_rotate_authorizer(&authorizer, &stranger),
            Err(Ok(Error::Unauthorized))
        );
        assert_eq!(
            client.try_set_submitter(&authorizer, &stranger),
            Err(Ok(Error::Unauthorized))
        );
        // Neither authorizer nor stranger can seize the admin role.
        assert_eq!(
            client.try_transfer_admin(&authorizer, &authorizer),
            Err(Ok(Error::Unauthorized))
        );
        assert_eq!(
            client.try_transfer_admin(&stranger, &stranger),
            Err(Ok(Error::Unauthorized))
        );
        assert_eq!(
            client.try_rotate_authorizer(&stranger, &stranger),
            Err(Ok(Error::Unauthorized))
        );
        // Nothing moved.
        assert_eq!(client.admin(), admin);
        assert_eq!(client.authorizer(), authorizer);
    }

    #[test]
    fn transfer_admin_moves_rotation_rights_not_authorizer() {
        let (env, admin, client) = setup();
        let authorizer = Address::generate(&env);
        let new_admin = Address::generate(&env);
        let authorizer2 = Address::generate(&env);
        client.rotate_authorizer(&admin, &authorizer);
        client.anchor(
            &authorizer,
            &hash(&env, 0x31),
            &Symbol::new(&env, "testnet"),
        );

        client.transfer_admin(&admin, &new_admin);
        assert_eq!(client.admin(), new_admin);
        assert_eq!(client.authorizer(), authorizer);

        // Old admin can no longer rotate; new admin can.
        assert_eq!(
            client.try_rotate_authorizer(&admin, &authorizer2),
            Err(Ok(Error::Unauthorized))
        );
        client.rotate_authorizer(&new_admin, &authorizer2);
        assert_eq!(client.authorizer(), authorizer2);

        // Registry content and index survived both handovers.
        assert_eq!(client.count(), 1);
        let next = client.anchor(
            &authorizer2,
            &hash(&env, 0x32),
            &Symbol::new(&env, "testnet"),
        );
        assert_eq!(next.index, 1);
    }

    #[test]
    fn public_reads_need_no_authorization() {
        // No mock_all_auths at all: every read must still succeed.
        let env = Env::default();
        let admin = Address::generate(&env);
        let contract_id = env.register(AegisAnchor, (admin.clone(),));
        let client = AegisAnchorClient::new(&env, &contract_id);
        assert_eq!(client.admin(), admin);
        assert_eq!(client.authorizer(), admin);
        assert_eq!(client.submitter(), admin);
        assert_eq!(client.version(), 2);
        assert_eq!(client.count(), 0);
        assert!(!client.has(&hash(&env, 0x41)));
        assert_eq!(client.get(&hash(&env, 0x41)), None);
        assert_eq!(client.get_by_index(&0), None);
    }

    #[test]
    fn record_round_trips_through_scval() {
        // Guards the wire shape JS clients decode (struct field order/names).
        let (env, submitter, client) = setup();
        let record = client.anchor(&submitter, &hash(&env, 0x0D), &Symbol::new(&env, "testnet"));
        let val: soroban_sdk::Val = record.clone().into_val(&env);
        let back = AnchorRecord::try_from_val(&env, &val).unwrap();
        assert_eq!(back, record);
    }
}
