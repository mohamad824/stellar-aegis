# Stellar Praesidium

## Never Lose Track of a Stellar Payout.

<!-- docs-consistency: v1
status: current
commit: 58ab20b
timestamp: 2026-12-25T20:40:00Z
reproduction: npm ci && npm run judge:path && npm test && node scripts/docs-consistency.mjs
result: synchronized to anchor 58ab20b; JS 611 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

Payment assurance infrastructure for marketplace payout operators. It prevents duplicate payouts, safely recovers uncertain payment outcomes, and provides verifiable settlement evidence on Stellar.

**Try it:** [Live demo](https://mohamad824.github.io/stellar-praesidium/) ·
[Plain-language guide](https://mohamad824.github.io/stellar-praesidium/start.html) ·
[Dashboard](https://mohamad824.github.io/stellar-praesidium/dashboard.html) (demo data labelled SIMULATION) ·
[Judge guide (60 seconds)](docs/JUDGE-GUIDE.md)

## Judge path — 60 seconds

`npm run demo:60` (alias `npm run judge:path`) runs the whole story offline in under a minute:
duplicate blocked, uncertain outcome held, settlement verified.
No PostgreSQL, no Rust, no installation beyond `npm ci` — the judge demo
runs the JavaScript engines only; Rust is the authoritative decision
specification bound to them by parity/differential tests, and is not
invoked by the demo (see ARCHITECTURE.md, "Execution paths"). Full validation is one command: `npm run validate:full` (docs gate + counted JS/Rust suites + verifier + demo). Specialist scripts remain for engineering; judges need only these two. If Horizon
cannot be reached the run says `HORIZON_UNAVAILABLE_STALE` and treats
the outcome as unverified — never as a pass.

## The problem

A marketplace pays hundreds of sellers. One network timeout creates uncertainty: was the seller paid or not? Three things go wrong:

- **Duplicate payouts** — the same seller gets paid twice.
- **Uncertain outcomes** — a timeout leaves the operator unsure whether
  the seller was paid. Sending again can pay twice; waiting strands the seller.
- **Unverifiable payments** — the operator cannot confidently prove to a
  seller or auditor what actually settled.

Built first for **marketplace payout operators using Stellar**. Payroll,
remittance, and batch disbursement teams face the same three problems.

### One concrete scenario: paying 500 sellers

A marketplace pays 500 sellers. A network interruption leaves one
payout's outcome uncertain. **Without Praesidium**, an operator who
retries before confirming the original can pay that seller twice.
**With Praesidium**, the payout carries a unique intent, duplicate
execution is blocked, the uncertain outcome enters RECOVER for
reconciliation against Stellar records, unsafe retry is prevented, and
VERIFIED settlement evidence is available. Praesidium does not eliminate
every payment failure: Stellar still settles transactions, SDP/wallets
still run disbursement and signing, and the operator still approves.

## The solution — three benefits

1. **Prevent duplicate payments** — the same payout cannot be processed twice.
2. **Recover uncertain payments** — an unclear outcome is investigated
   from Stellar records, never resent blindly.
3. **Verify payment settlement** — settlement is proven with evidence
   from the Stellar ledger that anyone can check.

Praesidium sits beside the Stellar SDK, Horizon/RPC, SDP, wallets, and
signers. It replaces none of them, holds no keys, and never signs or submits.

## How it works

One product, three pillars:

1. **PROTECT — prevent duplicate payments.** Check the recipient and
   payment, then reserve the payout once so a repeat attempt is blocked
   before signing.
2. **RECOVER — resolve uncertain payments.** If the outcome is unclear,
   investigate it from Stellar records; never resend blindly.
3. **VERIFY — prove settlement.** Prove the final outcome with Stellar
   ledger evidence anyone can check.

![Praesidium dashboard with labelled simulation data](docs/ux/after-dashboard-1280.png)

*Dashboard screenshot from the real demo page; its payment data is
labelled SIMULATION, not real transactions.*

## Quick start (5 steps)

1. Open the [live demo](https://mohamad824.github.io/stellar-praesidium/)
   and run the 60-second flow — no installation.
2. Open the [plain-language guide](https://mohamad824.github.io/stellar-praesidium/start.html)
   if you are not technical.
3. Clone this repo and run `npm ci`.
4. Run `npm run judge:path` — four stages, offline, exit 0 only on 4/4 PASS.
5. Run `npm run demo:60-7` for the full story, or `./verify.sh` to check
   the evidence yourself. Simulated steps are labelled SIMULATION;
   real testnet evidence is listed separately below.

## Proof and honest status

- **Tests:** JS suite: 611 pass / 0 fail / 31 skipped (PostgreSQL suites
  run in CI); Rust 62 pass / 0 fail.
- **Real testnet evidence** (operator-run, separate from simulation):
  100-payment operator run, an SDP 7.2.0 disbursement at ledger 6434451,
  and an x402 settlement at ledger 6443840.
- **Not yet validated:** pilot operator 0, independent reviewer 0,
  security audit 0, willingness-to-pay not measured. This is not
  production-ready and shared PostgreSQL is not proof of production HA.

## Plain-language glossary

| Technical term | What it means |
|---|---|
| Idempotency | Preventing the same payment from being sent twice |
| UNKNOWN outcome | The payment result cannot yet be confirmed |
| Replay protection | Preventing an old payment request from being reused |
| Ledger-backed evidence | Proof based on Stellar ledger records |
| Settlement verification | Confirming the payment was actually recorded |
| Fail-closed | The system refuses to continue when safety is unproven |
| Multi-operator | Several staff can use the system in a coordinated way |
| PostgreSQL shared registry | Shared storage recording each payment's protection status |

## See the difference yourself

Do not take the positioning on faith. Open the
[interactive comparison](https://mohamad824.github.io/stellar-praesidium/compare.html):
the same payout times out three ways — SDP alone, Horizon alone, and
SDP + Praesidium — and you step through what each one can and cannot
tell the operator. It is labelled SIMULATION; no real money moves.

## Read only these five

1. [Judge guide (60 seconds)](docs/JUDGE-GUIDE.md) — the whole product.
2. [Interactive comparison](compare.html) — Praesidium vs SDP vs Horizon, hands-on.
3. [Plain-language guide](start.html) — onboarding without jargon.
4. [Security model](SECURITY.md) — what is protected, and what is not claimed.
5. [Claims record](CLAIMS.md) — every claim with its evidence and limits.

Everything else — audits, dated reports, benchmarks, market notes — is
archive/reference material indexed in [docs/INDEX.md](docs/INDEX.md).
You do not need it to judge the product.

## Technical documentation

Engineers: the full engineering record (architecture, evidence
environments, deployment configuration, concurrency and signing detail)
lives in [docs/TECHNICAL-REFERENCE.md](docs/TECHNICAL-REFERENCE.md),
with [SECURITY.md](SECURITY.md) and [CLAIMS.md](CLAIMS.md) as the
claim-by-claim record. Primary docs: [QUICKSTART.md](QUICKSTART.md) ·
[ARCHITECTURE.md](ARCHITECTURE.md) · [DEMO.md](DEMO.md) ·
[INTEGRATION.md](INTEGRATION.md).

> **Canonical test count (26 Dec 2026, anchor `58ab20b`, `npm test` re-run): JS 611 pass / 0 fail / 31 skipped; Rust 62 pass / 0 fail.** Any other count anywhere in this repo is a dated historical checkpoint, labelled historical — not the current result.

**Signing authorization, in short:** A. In-memory unsigned authorization
is single-process only. B. File-backed signed authorization and file
burn are cross-process on one host/shared filesystem, not multi-host.
C. PostgreSQL-backed signed authorization and PostgreSQL burn are
shared across hosts using the same PostgreSQL database. This is not
proof of production HA.

**Deployment, in short:** strict mode is opt-in, not automatic; the
unconfigured default is permissive `single-operator` for local/demo use
with a warning on every evaluation. A multi-operator or production
deployment must configure strict/multi-operator explicitly and use
PostgreSQL — those paths refuse file/memory registries and fail closed
if PostgreSQL is unavailable. Detail:
[docs/TECHNICAL-REFERENCE.md](docs/TECHNICAL-REFERENCE.md).
