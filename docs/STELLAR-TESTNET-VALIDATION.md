# Stellar testnet — Stellar Praesidium real independent validation (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: d1e2371c87805589075c0bbd09c30c0c7ccad641
timestamp: 2026-12-25
reproduction: clean-clone probe run at baseline commit; matrix/commands recorded in body
result: actual results recorded in body at stated commit/date; gate does not re-run
validation: operator-run
historical-reason: dated operator-run validation report (25 Dec 2026, baseline d1e2371); kept as evidence, superseded by later reports
-->

Baseline commit `d1e2371c87805589075c0bbd09c30c0c7ccad641`, clean clones in /tmp,
Node v24.22.1, npm 10.9.4, cargo/rustc 1.100.1, Linux x86_64, no Docker.
Reviewers were separate operator-run agents, NOT external reviewers; pilot 0.
Video held, BUIDL not submitted, no mainnet.

Anchor tx 721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44
retrieved directly from Horizon testnet: ledger 6427279, successful=true.
Contract CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB.
TESTNET-EVIDENCE-10 scenarios labelled real/simulated in that file.
New disposable-account payment matrix this run: NOT TESTED (no signing).

## Corrections from independent Horizon check (25 Dec 2026)
- S3 tx 4d8f2be2… was included failed in ledger 6419172; JSON `ledger:null`
  understates it. Evidence JSON is hash-chained/anchored, so it is annotated
  here, not edited.
- S5 tx c665b46d… is Horizon 404 (tx_too_late, never included); its explorer
  link will 404. Label: never-included rejected envelope.
- 12/13 evidence hashes retrievable, success/ledger matching; chain head
  39acb1c4…9467 recomputed independently = anchored hash.
- Duplicate/unauthorized/zero anchor simulations: Contract #2/#1/#3.
