# Soroban evidence anchoring — decision (24 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 2480274
timestamp: 2026-12-24
reproduction: decision record; superseded deployment in docs/TESTNET-DEPLOYMENT.md
result: SUPERSEDED 25 Dec 2026 by live testnet Soroban anchor (body)
validation: operator-run
historical-reason: decision superseded 25 Dec 2026 by live testnet anchor; kept as decision record
-->

> **SUPERSEDED (25 Dec 2026).** Praesidium now has its own Soroban evidence
> anchor on Stellar testnet:
> `CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI`, with the
> `TESTNET-EVIDENCE-10.json` chain head anchored at ledger 6425129.
> Contract source, deployment txs, independent-verification steps, and
> honest limits: [`SOROBAN-ANCHOR.md`](SOROBAN-ANCHOR.md). The original
> reasoning below is kept for the record; its revisit condition
> ("anchor only the head hash, operator-signed, with contract source +
> testnet deployment published") is what was implemented. The GateCheck
> anchor mentioned below remains GateCheck's, not Praesidium's.

Original decision: do NOT deploy a new Soroban anchor contract for Praesidium in this
upgrade. Reasoning: (1) measurable value today is low — settlement proof
already comes from Horizon ledger evidence bound to reservations, and the
hash chain + standalone verifier give tamper evidence without contract
risk; (2) GateCheck already has a testnet evidence anchor
CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC (referenced
honestly as GateCheck's, not Praesidium's); duplicating it adds audit surface,
upgrade-key and rent questions judges cannot verify quickly; (3) the
unsigned Soroban invocation descriptor adapter already exists
(src/integrations.mjs sorobanInvocation). Revisit when a pilot needs
on-chain anchoring of chain heads; then anchor only the head hash,
operator-signed, with contract source + testnet deployment published.
