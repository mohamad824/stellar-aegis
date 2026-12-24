# Stellar Aegis

**Secure Every Payment. Recover Every Failure.**

Stellar Aegis is the combined prevent+recover layer for Stellar payout and
agent-payment operators, built on Stellar Gatecheck and Stellar SettleBack.
Gatecheck prevents failure before sending; SettleBack recovers and reconciles
after failure. Aegis joins both into one closed loop. No custody, no keys,
no signing, no execution — every action is an unsigned XDR for a human signer
outside Aegis.

Demo60: https://mohamad824.github.io/stellar-aegis/ · Evidence: https://mohamad824.github.io/stellar-aegis/evidence.html

## Closed loop
1. Preflight recipient check (Gatecheck, live Horizon)
2. Verdict GO / RISKY / WILL FAIL with reasons (GO is not a guarantee)
3. Unsigned repair plan per signer
4. Anti-duplicate reservation (Duplicate Guard, idempotency-key bound)
5. Final gate verifyBeforeSigning (sequence freshness + reservation binding; failure = DRAFT — DO NOT SIGN, reservations released)
6. Monitor transaction outcome
7. Diagnose root cause per operation from envelope + result XDR
8. Recovery plan, unsigned XDR per signer
9. Reconcile expected vs on-chain one-to-one
10. Receipt

## Run
```
npm install
npm test
node bin/aegis.mjs check <destination> <amount> [CODE:ISSUER]
node bin/aegis.mjs recover <txHash>
```

## Relation to the two submitted entries
Gatecheck (BUIDL 55075) prevents; SettleBack (BUIDL 56196) recovers. Aegis is
the combined layer above both — same engines, one loop, one receipt. It does
not replace SDP, wallets, or x402 facilitators; it sits beside them.

## Honest limits
No customer pilot. No independent reviewer or validation. Traction 0.
See CLAIMS.md.
