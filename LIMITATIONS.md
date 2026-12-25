# Limitations
Pilot 0; independent reviewer/audit 0; traction 0/0; not production-ready.
PostgreSQL/multi-node = single-host simulation, not multi-host/failover proof;
async replication can lose acknowledged commits (window = lag at kill).
Horizon trusted for ledger evidence. Signing authorization in-process.
Soroban anchor deployed on testnet only (v1 + Evidence Registry v2 + key-ceremony anchor, verified live 25 Dec 2026); no mainnet deployment. Anchor proves commitment, not evidence correctness.
Certificate digest = integrity, not a signature or proof of payment alone.
