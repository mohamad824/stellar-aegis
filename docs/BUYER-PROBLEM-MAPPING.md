# Buyer–Problem Mapping — who pays, for which failure

<!-- docs-consistency: v1
status: current
commit: 269fdfd
timestamp: 2026-12-25T20:36:00Z
reproduction: npm run demo:market-fit
result: buyer segments mapped to payout failure classes and the VALIDATE/PROTECT/RECOVER/VERIFY stage that addresses each; demand unproven, pilot 0, reviewer 0
validation: operator-run
-->

Pilot 0, independent reviewer 0, willingness-to-pay unmeasured.
This mapping is a hypothesis instrument for the pilot
(docs/PILOT-EVALUATION-PLAN.md), not customer evidence. Pain
evidence from public mainnet data is in docs/PAIN-EVIDENCE.md
(operator-run daily scan; not a pilot, not traction).

## Primary buyer

**Marketplace payout operator using Stellar** — pays hundreds to
thousands of sellers per run, owns the support queue when a seller
says "I was not paid" or finance finds a double payment, and signs
with their own keys (Praesidium never custodies, signs, or
submits). Economic buyer: head of payments/operations. Technical
evaluator: the engineer who owns the payout pipeline and its retry
logic. Secondary segments, same failure classes: payroll,
remittance, and batch disbursement operators.

## Failure class → cost owner → stage

| Failure class | What it costs the buyer | Stage | What Praesidium does |
|---|---|---|---|
| Duplicate payout (blind retry of a settled payment) | Direct loss of the duplicated amount, recovery effort, seller-relations damage | PROTECT | Exactly-once reservation under sender + idempotency key; second attempt blocked before signing |
| UNKNOWN outcome (timeout/lost response) | Support tickets, stranded seller, manual Horizon archaeology, unsafe retry decision | RECOVER | Investigate by hash; settle only on ledger proof; reissue only on proven failure classes |
| Recipient cannot receive (missing trustline, frozen/unauthorized asset, look-alike issuer) | Failed batch rows, re-runs, delayed seller payment | VALIDATE | Preflight verdict GO/RISKY/WILL_FAIL with reasons + unsigned repair plan before execution |
| Unauthorized/altered execution (wrong XDR signed) | Payment to the wrong party/amount, audit failure | PROTECT | Final signing gate binds XDR bytes to the validated plan; one-time signing authorization |
| Unprovable settlement (audit/support dispute) | Finance reconciliation time, dispute losses, compliance risk | VERIFY | Ledger-backed receipts anyone can check offline; hash-chained evidence |
| Partial batch failure (some rows settle, some fail) | Spreadsheet reconciliation, double-pay risk on re-run | RECOVER + VERIFY | One-to-one expected-vs-on-chain reconciliation with per-row status |

## Why existing layers do not already cover this

Stellar settles transactions; the SDK builds them; Horizon/RPC
reports them; SDP runs disbursement operations; wallets/signers
authorize them. None of those, by itself, gives the operator an
independent duplicate-protection, UNKNOWN-recovery, and
audit-evidence layer across their own systems and retries —
especially when the operator's own database and the ledger
disagree about what happened. Praesidium complements those layers
and replaces none of them (docs/ECOSYSTEM-COMPATIBILITY.md).

## What would falsify the mapping

- Operators report duplicates/UNKNOWNs are already handled to
  their satisfaction by SDP/own tooling at lower cost.
- Incident rate × cost per incident (docs/MARKET-FIT.md assumptions)
  measures below the price hypothesis in a real pilot.
- Integration effort exceeds the 2-hour pilot budget
  (docs/PILOT-EVALUATION-PLAN.md) for a typical operator backend.

Each falsifier is measurable in one pilot; until one runs, demand
stays unproven and is stated that way everywhere.
