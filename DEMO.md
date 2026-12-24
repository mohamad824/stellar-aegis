# Demo 60-90s (video held by Zul)
A Safe payment ALLOW -> B destination substitution DENY -> C concurrent
duplicate one winner -> D UNKNOWN timeout, no blind retry, ledger resolves
-> E tampered receipt INVALID -> F real testnet tx + independent verify.
Run: npm run demo; node bin/aegis.mjs verify docs/TESTNET-EVIDENCE-10.json
Simulations labelled; testnet hashes real (docs/TESTNET-EVIDENCE-10.json).
