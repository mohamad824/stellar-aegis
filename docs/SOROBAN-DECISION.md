# Soroban evidence anchoring — decision (24 Dec 2026)
Decision: do NOT deploy a new Soroban anchor contract for Aegis in this
upgrade. Reasoning: (1) measurable value today is low — settlement proof
already comes from Horizon ledger evidence bound to reservations, and the
hash chain + standalone verifier give tamper evidence without contract
risk; (2) GateCheck already has a testnet evidence anchor
CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC (referenced
honestly as GateCheck's, not Aegis's); duplicating it adds audit surface,
upgrade-key and rent questions judges cannot verify quickly; (3) the
unsigned Soroban invocation descriptor adapter already exists
(src/integrations.mjs sorobanInvocation). Revisit when a pilot needs
on-chain anchoring of chain heads; then anchor only the head hash,
operator-signed, with contract source + testnet deployment published.
