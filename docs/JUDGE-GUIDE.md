# Judge Guide — Stellar Praesidium (60 seconds)

<!-- docs-consistency: v1
status: current
commit: d15bda0
timestamp: 2026-12-26T08:32:00Z
reproduction: npm run judge:path
result: synchronized to anchor d15bda0; JS 573 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

## What is Stellar Praesidium? (15 seconds)

**Never Lose Track of a Stellar Payout.** Praesidium helps payout
operators prevent duplicate payments, investigate uncertain
transactions, and verify that payments have actually settled. It is
non-custodial: it holds no keys and never signs or submits.

## What problem does it solve? (15 seconds)

A marketplace pays hundreds of sellers on Stellar. A payout can be
sent twice, a timeout can hide whether a seller was paid, and the
operator may be unable to prove what settled. Resending an uncertain
payment can pay twice; waiting strands the seller.

## How does it work? (15 seconds)

1. **VALIDATE** — check the recipient and payment before signing.
2. **PROTECT** — reserve the payout once; a repeat attempt is blocked.
3. **RECOVER** — investigate an uncertain outcome; never resend blindly.
4. **VERIFY** — prove the outcome with Stellar ledger evidence.

## What makes it different? (15 seconds)

Stellar settles transactions, SDP runs disbursement operations, and
wallets sign. Praesidium is the independent layer around them:
duplicate protection, safe recovery of uncertain outcomes, and
evidence anyone can check. It replaces none of them. See
[compare.html](../compare.html) for Praesidium vs SDP vs Horizon.

## How can I verify the demo?

- **Browser, no install:** open the
  [live demo](https://mohamad824.github.io/stellar-praesidium/) and run
  the 60-second flow, then the
  [dashboard](https://mohamad824.github.io/stellar-praesidium/dashboard.html)
  (demo data labelled SIMULATION).
- **Terminal:** `npm ci && npm run judge:path` — four offline stages,
  exit 0 only on 4/4 PASS. Then `npm run demo:60-7` for the full story
  and `./verify.sh` to check evidence yourself.
- **Plain language:** the
  [start guide](https://mohamad824.github.io/stellar-praesidium/start.html)
  explains every step without jargon.

## What is proven, simulated, and not yet validated?

| Category | What it covers |
|---|---|
| Proven (operator-run) | JS 573 pass / 0 fail / 31 skipped (PostgreSQL suites in CI), Rust 62 pass; real testnet runs: 100-payment operator run, SDP 7.2.0 disbursement at ledger 6434451, x402 settlement at ledger 6443840 |
| Simulated (labelled) | Dashboard demo data, the 500-payment scenario, the 60-second browser flow fixtures, fault-injection scenarios |
| Not yet validated | Pilot operator 0, independent reviewer 0, security audit 0, willingness-to-pay not measured, not production-ready, shared PostgreSQL is not proof of production HA |

Plain-language glossary: see the
[README](../README.md#plain-language-glossary). Full technical record:
[INDEX.md](INDEX.md), [../SECURITY.md](../SECURITY.md),
[../CLAIMS.md](../CLAIMS.md).
