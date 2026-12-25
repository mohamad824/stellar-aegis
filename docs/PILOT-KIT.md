# Pilot kit — Stellar Praesidium (self-serve)

<!-- docs-consistency: v1
status: current
commit: b1da348
timestamp: 2026-12-25T15:30:00+07:00
reproduction: npm ci; npm run pilot -- --operator <name> --network testnet --destination G... --amount 25 --asset XLM --memo pay-1 --key <stable-idempotency-key>
result: customer pilot count 0 (25 Dec 2026); onboarding checklist, operator-reported integration-time measurement and structured feedback added; no pilot, feedback, or integration-time data exists yet
validation: operator-run
-->

**Customer pilot count: 0 (25 Dec 2026).** No operator has run
Praesidium on a real payout yet, no operator feedback has been
received, and no integration time has been measured. This kit lets the
first operator onboard without the author, time their own integration,
and return structured feedback. Nothing in this kit fabricates a
pilot: a dry run is not a pilot, and a feedback form is not a pilot.

## Onboarding (operator, self-serve)

Prerequisites: Node >= 22.13.0 (see `engines` in `package.json`), your
own Stellar sender/destination accounts, and your own signer/wallet/PSP.
Praesidium is non-custodial: it never holds keys, never signs, never
submits. Signing and submission stay with the signer you already trust.

1. **Install.** Clone, `npm ci`. Time it (stage: `install`).
2. **Dry run with your own values** (no network, nothing signed):

   ```
   npm run pilot -- --operator "Your Org" --network testnet \
     --sender G... --destination G... --amount 25 --asset XLM \
     --memo pay-1 --key <stable-idempotency-key>
   ```

   It reserves the payout in the Duplicate Guard, attempts the same
   payout again (must be refused), runs the failure simulator, and
   writes `pilot-result.md` + `pilot-result.json` (refuses to overwrite
   either without `--force`; `--out <path>` relocates both; exit 0 =
   controls PASS, 1 = FAIL, 2 = invalid input). Running it bare uses
   checksum-valid EXAMPLE addresses and flags them as defaults in the
   output — re-run with your own values before publishing anything.
   Time it (stage: `dry-run`).
3. **Wire the gate before your signer.** Validation/reservation run
   before your signer signs the unsigned handoff. Two decisions are
   yours and both are load-bearing:
   - a **persistent** duplicate-guard store (file/Postgres). The pilot
     script's in-memory store proves the control in one process only;
     duplicates would survive a restart if you ship that.
   - a **stable idempotency key** per payout from your own system,
     reused unchanged on every retry. Without it there is no hard
     duplicate protection, only similarity warnings.
   Time it (stage: `wiring`).
4. **First real payout.** One payout, gate first, then your signer,
   then record the ledger tx hash in `pilot-result.md`. Time it
   (stage: `first-payout`). Only this step, done by an operator on a
   real payout with the hash recorded, counts as a pilot.
5. **Publish pass or fail.** Problems found are the most valuable
   output. Publish the filled `pilot-result.md` (+ JSON) or open an
   issue on the project repository with the feedback section filled in.
   The project does not claim any operator is piloting Praesidium
   until an operator publishes a filled result with a real tx hash.

## Integration-time measurement

Integration time is **operator-reported and self-timed** — the script
measures only its own runtime and never invents stage minutes.
Unreported stages stay `null` in `pilot-result.json`; the reported
total sums reported stages only and says so.

| Stage | Start | Stop | Flag |
|---|---|---|---|
| install | clone begins | `npm ci` exits 0 | `--minutes-install N` |
| dry-run | first pilot command | PASS with your own values | `--minutes-dry-run N` |
| wiring | first line of gate code | gate runs before your signer with a persistent store | `--minutes-wiring N` |
| first-payout | gate call for payout #1 | ledger tx hash recorded | `--minutes-first-payout N` |

`--started-at <ISO 8601>` additionally records wall-clock from when you
started to the dry-run result. Report interruptions honestly (note them
in the feedback section) rather than silently excluding them: with
pilot count 0 there is no baseline, and the first honest number —
however large — is worth more than a flattering one. No integration
time is claimed by the project until an operator publishes one.

## Feedback

The generated `pilot-result.md` carries the structured feedback
section: stage reached, where you got stuck (exact step + error text),
severity (blocker/major/minor/none), documentation gap, signer used,
production guard-store choice, whether you would run a real payout
through it and why, and consent to publish under your operator name.
Feedback from a dry run is welcome and valuable; it is labelled
feedback, never upgraded to a pilot.

Outreach note: this kit is published for whoever finds it. No operator
has been recruited, onboarded, or measured yet.
