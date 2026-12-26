# Limitations
Pilot 0; independent reviewer/audit 0; traction 0/0; not production-ready.
PostgreSQL evidence = one-host chaos 48/48 (CI 51877068480) + physical
two-runner-VM chaos PASS (51876357366; chassis/AZ anti-affinity not
guaranteed); promotion is manual — no automated failover/leader
election/fencing agent, no disk-full/PITR/backup-restore proof, not a
production deployment. Async replication can lose acknowledged commits
(window = lag at kill); only synchronous_commit=remote_apply reservations
carry the lost=0 claim, at the price of write unavailability when the
standby is down/lagging.
Horizon trusted for ledger evidence. Signing authorization in-process.
Soroban anchor deployed on testnet only (v1 + Evidence Registry v2 + key-ceremony anchor, verified live 25 Dec 2026); no mainnet deployment. Anchor proves commitment, not evidence correctness.
Certificate digest = integrity, not a signature or proof of payment alone.
