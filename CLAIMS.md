# Claims — Stellar Aegis

**Secure Every Payment. Recover Every Failure.**

| Claim | Evidence | Limit |
|---|---|---|
| Preflight verdict + unsigned repair | stellar-gatecheck@2.1.7 dependency, gatecheckOne + buildRepairPlan | GO is not a guarantee; re-check before signing |
| Recovery diagnosis + unsigned plan | SettleBack engines in src/engines, diagnoseTx + recoveryPlan | Operator-run evidence from SettleBack; not a third-party audit |
| Anti-duplicate reservation + final gate | reservePlan + verifyBeforeSigning, tests | Single-host file/memory store in this repo; PostgreSQL store carried from SettleBack |
| Reconciliation one-to-one | reconcile() | Ambiguous identical rows need memo/idempotency key |
| No custody, no keys, no execution | No signing code in product path | Signer is outside Aegis |

Known gaps, stated plainly: customer pilot zero (highest impact), no
independent reviewer, no independent validation, traction 0 stars / 0 forks,
multi-host production deployment not proven (simulation only, from SettleBack).
Clean-clone reproduction is operator-run, not independent validation.
