# BUIDL draft — Stellar Aegis (NOT submitted)

Name: Stellar Aegis
Tagline: Secure Every Payment. Recover Every Failure.
Repo: https://github.com/mohamad824/stellar-aegis
Demo: https://mohamad824.github.io/stellar-aegis/
Video: (pending upload by Zul)

Combined prevent+recover layer above Gatecheck (preflight verdict + unsigned
repair before sending) and SettleBack (duplicate-guarded recovery +
reconciliation after failure). One closed loop: check recipient, verdict
GO/RISKY/WILL FAIL, repair unsigned, anti-duplicate reservation, final gate,
monitor outcome, diagnosis, recovery plan, reconciliation, receipt. No
custody, no keys, no execution. Distinct from the two submitted entries:
Gatecheck prevents, SettleBack recovers, Aegis is the combined layer.
Honest limits: pilot zero, no independent reviewer, traction 0/0.
Submit only after Zul preview + explicit confirmation.
