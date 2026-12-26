<!-- docs-consistency: v1
status: current
commit: 0c45573
timestamp: 2026-12-26
reproduction: git clone https://github.com/mohamad824/stellar-praesidium && cd stellar-praesidium && ./verify.sh
result: review package index; JS 529 pass / 0 fail / 20 skipped operator-run; independent reviewer 0, no audit claimed
validation: operator-run
-->

# External Review Package

For a reviewer who does not trust the author. Nothing here is an
independent audit or independent validation until an external person
runs it and publishes their own result. Reviewer count today: **0**.

## Start here (exact commit)

```bash
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium
git checkout 4054d63
./verify.sh            # Python-stdlib only: adversarial 11/11 suites (88 checks), blind 80/80
npm ci
npm run validate:top5  # 12 scenarios, machine-readable JSON, 12/12
npm run demo:core      # SIMULATED judge demo, labelled
npm run judge:path     # offline judge path
npm test               # JS 529 pass / 0 fail / 20 skipped
```

## What to read

- Threat model: `THREAT-MODEL.md`
- Security architecture and guarantees/limits: `SECURITY.md`,
  `docs/SECURITY-MODEL.md`
- Attack scenarios and adversarial results:
  `docs/ADVERSARIAL-VALIDATION.md`, `independent-validation/`
- Validation challenge (reviewer-chosen seed/tamper):
  `docs/VALIDATION-CHALLENGE.md`
- Known limitations: `LIMITATIONS.md` — pilot 0, reviewer 0, not
  production-ready, Horizon trusted for ledger evidence, signing
  authorization scope stated per deployment shape.
- Production deployment requirements: `DEPLOYMENT.md`,
  `docs/PRODUCTION-READINESS-GATE.md` (verdict: pilot-ready testnet,
  not production-ready).
- Reviewer result template: `docs/REVIEWER-RESULT-TEMPLATE.md`;
  file results via the validation-report issue template.

## Evidence separation

Unit/integration tests, simulation, operator-run testnet evidence,
mainnet read-only pain evidence, and independent validation are
labelled separately everywhere. A valid digest or signature proves
integrity relative to a pinned key, never that a payment occurred;
settlement requires matching ledger evidence.
