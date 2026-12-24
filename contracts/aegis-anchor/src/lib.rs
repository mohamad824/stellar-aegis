//! Stellar Aegis evidence anchor.
//!
//! Anchors a 32-byte evidence hash (e.g. the head of an Aegis evidence
//! hash-chain) together with a network context label, so anyone can later
//! prove that this exact hash was committed on-chain at a given ledger by
//! an authorized submitter. The contract stores no evidence itself and
//! makes no claim about the evidence contents — it is a timestamped,
//! first-write-wins commitment registry.
//!
//! Rules:
//! - Only the authorized submitter set at construction (rotatable by the
//!   current submitter) may anchor; the submitter must authorize the call
//!   (`require_auth`).
//! - An evidence hash can be anchored exactly once; duplicates are
//!   rejected, so an existing record can never be overwritten or
//!   re-attributed.
//! - The all-zero hash is rejected as invalid.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env,
    Symbol,
};

/// ~30 days of ledgers (5s/ledger), extended on every write/read touch.
const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 518_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// Caller is not the authorized submitter.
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
    pub submitter: Address,
    /// 0-based sequence number of this anchor in the registry.
    pub index: u64,
    pub ledger: u32,
    pub timestamp: u64,
}

/// Emitted on every successful anchor. Topics: ("anchor", evidence_hash);
/// data map: {submitter, network, index}.
#[contractevent(topics = ["anchor"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Anchored {
    #[topic]
    pub evidence_hash: BytesN<32>,
    pub submitter: Address,
    pub network: Symbol,
    pub index: u64,
}

/// Emitted when the authorized submitter rotates. Topics: ("rotate",);
/// data map: {current, new_submitter}.
#[contractevent(topics = ["rotate"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubmitterRotated {
    pub current: Address,
    pub new_submitter: Address,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Submitter,
    Count,
    Record(BytesN<32>),
}

#[contract]
pub struct AegisAnchor;

#[contractimpl]
impl AegisAnchor {
    /// Sets the single authorized submitter for this registry.
    pub fn __constructor(env: Env, submitter: Address) {
        env.storage().instance().set(&DataKey::Submitter, &submitter);
        env.storage().instance().set(&DataKey::Count, &0u64);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Anchor `evidence_hash` under `network` context. Returns the stored
    /// record. Rejects unauthorized callers, the zero hash, and duplicates.
    pub fn anchor(
        env: Env,
        submitter: Address,
        evidence_hash: BytesN<32>,
        network: Symbol,
    ) -> Result<AnchorRecord, Error> {
        submitter.require_auth();
        if submitter != Self::submitter(env.clone()) {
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
        env.storage()
            .instance()
            .set(&DataKey::Count, &(index + 1));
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

    /// Rotate the authorized submitter. Only the current submitter,
    /// authorizing the call, may do this.
    pub fn set_submitter(env: Env, current: Address, new_submitter: Address) -> Result<(), Error> {
        current.require_auth();
        if current != Self::submitter(env.clone()) {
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

    /// The authorized submitter.
    pub fn submitter(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Submitter)
            .expect("contract not initialized")
    }

    /// Look up an anchored record by evidence hash.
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

    /// Whether this evidence hash has been anchored.
    pub fn has(env: Env, evidence_hash: BytesN<32>) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::Record(evidence_hash))
    }

    /// Total number of anchors in the registry.
    pub fn count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
    use soroban_sdk::{IntoVal, TryFromVal};

    fn setup() -> (Env, Address, AegisAnchorClient<'static>) {
        let env = Env::default();
        env.mock_all_auths();
        let submitter = Address::generate(&env);
        let contract_id = env.register(AegisAnchor, (submitter.clone(),));
        let client = AegisAnchorClient::new(&env, &contract_id);
        (env, submitter, client)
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
        assert_eq!(client.get(&h), Some(record));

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
    }

    #[test]
    fn submitter_rotation_moves_authorization() {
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
    fn record_round_trips_through_scval() {
        // Guards the wire shape JS clients decode (struct field order/names).
        let (env, submitter, client) = setup();
        let record = client.anchor(&submitter, &hash(&env, 0x0D), &Symbol::new(&env, "testnet"));
        let val: soroban_sdk::Val = record.clone().into_val(&env);
        let back = AnchorRecord::try_from_val(&env, &val).unwrap();
        assert_eq!(back, record);
    }
}
