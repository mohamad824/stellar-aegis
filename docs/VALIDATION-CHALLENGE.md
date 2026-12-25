# Independent Validation Challenge — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: b296bb5
timestamp: 2026-12-25T10:30:00Z
reproduction: git clone https://github.com/mohamad824/stellar-praesidium && cd stellar-praesidium && ./verify.sh
result: challenge strengthened 25 Dec 2026; external reviewer count remains 0 until a non-author publishes results
validation: operator-run
-->

External reviewer count today: **0**. This challenge exists to
change that honestly — self-validation is never relabelled.

## The challenge (30–60 minutes, no trust in the authors)

1. Clone at a commit you pin yourself; record the hash.
2. Run `./verify.sh` (Python 3 stdlib only, no install, no
   network, no secrets). Expected: adversarial suites PASS,
   blind seed cases PASS, signed report VERIFIED against the
   pinned issuer in `independent-validation/trusted-issuers.json`.
3. Break it: pick your own blind seed
   (`RIVF_SEED=<your-string> ./verify.sh`), tamper a receipt,
   replay an authorization, forge a settlement claim. Expected:
   INVALID / UNVERIFIED, never false VERIFIED.
4. Optional deeper tier: `npm ci && npm run judge:path &&
   npm run validate` and re-fetch testnet hashes in
   `docs/PILOT-EVIDENCE.md` from Horizon yourself.
5. Publish your result — pass or fail — using the template in
   `.github/ISSUE_TEMPLATE/validation-report.yml` or anywhere
   public, then link it. A published failure counts as a
   successful challenge response and gets fixed in the open.

## Rules that keep it independent

- Authors and their agents cannot count as reviewers.
- The seed and any tampering must be chosen by the reviewer.
- Reports must name the exact commit and commands run.
- VERIFIED means evidence integrity relative to a pinned issuer
  key — not proof a payment occurred; settlement needs ledger
  evidence (see `docs/RECEIPT-VERIFICATION.md`).

## Recognition

Reviewers who publish a complete report are credited by name/handle
in `docs/INDEPENDENT-VALIDATION.md` with a link to their report,
whatever the verdict. No payment is offered; do not claim one.
