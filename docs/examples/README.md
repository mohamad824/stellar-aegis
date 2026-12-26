# Independent-verifier example bundles

Generated from code (`buildExampleBundles()` in
`src/independent-verifier.mjs`); regenerate with:

```sh
node bin/praesidium-independent-verify.mjs --write-examples docs/examples
```

Verify any bundle (machine-readable JSON, exit 0 = VALID, 1 = INVALID
or INCOMPLETE, 2 = usage/unreadable):

```sh
node bin/praesidium-independent-verify.mjs docs/examples/valid-bundle.json
```

| File | Expected verdict | Defect it isolates |
| --- | --- | --- |
| `valid-bundle.json` | VALID | — (full recovery: UNKNOWN → FAILED → repair → one reissue → CONFIRMED with ledger proof → SETTLEMENT_VERIFIED) |
| `invalid-forged-receipt.json` | INVALID | `RECEIPT_DIGEST_MISMATCH` |
| `invalid-modified-chain-hash.json` | INVALID | `HASH_MISMATCH` |
| `invalid-rollback-head.json` | INVALID | `ROLLBACK_HEAD_REGRESSION`, `ROLLBACK_OR_FORK` |
| `invalid-unknown-to-confirmed.json` | INVALID | `UNKNOWN_TO_CONFIRMED_WITHOUT_PROOF` |
| `invalid-duplicate-reservation-expired-auth.json` | INVALID | `DUPLICATE_RESERVATION`, `EXPIRED_AUTHORIZATION_USED` |
| `invalid-incomplete-recovery.json` | INVALID | `INCOMPLETE_RECOVERY_CLAIMED_COMPLETE` |

Identities, hashes and timestamps are synthetic and fixed, so the
examples verify identically forever (freshness is judged at time of
use inside the bundle, not against the wall clock). They are not a
real payment and prove nothing about any ledger transaction.
