# Audit Baseline — 25 Dec 2026 (base 730373b)
Architecture: Rust decision kernel + JS Horizon/XDR transport + optional PostgreSQL/SQLite.
Verified before this phase: JS 124 pass, Rust 57/57, parity 1,200 vectors, PG race
8/32/100/200 one winner, hash-chain no-fork, testnet evidence 10 scenarios,
blind validation defect fixed. Unverified: pilot 0, independent reviewer 0,
traction 0/0, multi-host production, Freighter live extension.
Weaknesses found: no unified intent-vs-envelope decision API
(ALLOW/DENY/HOLD/UNKNOWN/REAPPROVAL), no firewall policy layer, no portable
certificate, no 1,000-request multi-node sim, memo bytes decoding bug.
Top improvements ranked: 1 intent fingerprint+gate 2 firewall 3 autopilot
4 certificate 5 multi-node sim 6 red-team matrix 7 CLI verify 8 docs/report.
