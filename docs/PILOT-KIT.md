# Pilot kit — Stellar Praesidium (self-serve)

<!-- docs-consistency: v1
status: current
commit: 2480274
timestamp: 2026-12-25T01:40:23Z
reproduction: npm ci; npm run pilot -- --destination G... --amount 25 --asset XLM --memo pay-1 --key <stable-idempotency-key>
result: customer pilot count 0 (25 Dec 2026); kit ready for first operator dry run
validation: operator-run
-->

**Customer pilot count: 0 (25 Dec 2026).** No operator has run Praesidium
on a real payout yet. This kit lets the first operator do a dry run
in one command, without the author, and publish the result.

```
npm ci
npm run pilot -- --destination G... --amount 25 --asset XLM --memo pay-1 --key <stable-idempotency-key>
```

What it does (real engine, no network, no keys, nothing signed or
submitted): reserves the payout in the Duplicate Guard, attempts the
same payout again (must be refused — duplicate protection), runs the
failure simulator, and writes `pilot-result.md` as a fill-and-publish
template.

A dry run is not a pilot. A pilot = a real payout where Praesidium
validation/reservation/gate ran before your own signer signed, with
the ledger tx hash recorded in `pilot-result.md`. Publish pass or
fail; problems found are the most valuable output.

Outreach note: this kit is published for whoever finds it. The
project does not claim any operator is piloting Praesidium until a filled
`pilot-result.md` with a real tx hash is published by that operator.
