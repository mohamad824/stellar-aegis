# Validation protocol — Stellar Praesidium

For an outside reviewer who did not write the implementation. Goal:
reproduce or refute the evidence-format claims without help from the
author, then publish either outcome.

## 1. Environment

- Clean clone of https://github.com/mohamad824/stellar-praesidium
  at a recorded commit (`git rev-parse HEAD`).
- `python3` >= 3.9, standard library only. No network needed for
  the default run; note in your report whether you ran offline.
- Optional for `--full`: Node >= 22.13 and npm.

## 2. Run

```bash
cd stellar-praesidium && ./verify.sh   # python-only, one command
./verify.sh --full                     # + main JS suite via npm
```

Record: exact command, exit code, full stdout (SUMMARY table + commit hash), and the generated files in `independent-validation/reports/` (`environment.json` already captures
commit, branch, Python version, platform and timestamp).

Expected at the current revision: bundle `VERIFIED`, certificate
`VERIFIED`, adversarial 11/11 suites (88 checks) PASS, blind seed cases
80/80 PASS, `RESULT: PASS`,
exit 0. **Any deviation is a finding** — report it as-is; do not
silently fix and re-report a pass. A failed reproduction is as
valuable as a passing one.

## 3. Attack beyond the shipped suites

The shipped adversarial suites cover replay, duplicate settlement,
stale evidence, forked history, forged receipt/certificate,
dual-source disagreement, invalid signature, network partition
(one epoch, one leader), recovery after acknowledged writes
(settlement proof bound to transaction hash + operation index) and
tampered evidence (including re-sealed reports). You are encouraged to go further, e.g.:

- mutate any fixture field and confirm the verdict flips;
- reseal a receipt with a false claim and confirm rejection;
- present a forked bundle against the anchored head;
- sign a certificate with your own key and confirm pinned-trust
  rejection;
- feed malformed JSON, type-confused fields, oversized inputs.

Use the CLI in `verifier/independent-verifier/cli.py`; exit 0 means
`VERIFIED` and nothing else may exit 0.

## 4. Judge the claims

Map each claim in `../CLAIMS.md` to what you actually executed.
Distinguish three evidence classes and never upgrade one into
another: (a) independently reproduced by you, (b) operator-run
evidence shipped in the repo, (c) untested. Pilot, reviewer and
traction counts are 0 until a named outside party says otherwise —
including you, if you publish.

## 5. Publish

Publish pass or fail with: commit SHA, environment, exact commands,
unedited outputs, `reports/*.json`, and any deviations from this
protocol. If you seal your report, publish the Ed25519 public key
through an independent channel: an ephemeral seal does not prove
identity, and a signature only proves integrity relative to its
key, not that the claims inside are true. The repo's `docs/REVIEWER-RESULT-TEMPLATE.md` is a ready
format. Do not label author-run results as independent validation,
and do not let the author edit your report before publication.

## 6. Stable issuer, rotation, revocation

Committed reports are sealed by `praesidium-operator-2026`, pinned
in `trusted-issuers.json` (public key + validity/rotation/revocation
windows; private key never in the repo). Verify with
`cli.py report reports/rivf-report.json --trusted-issuers trusted-issuers.json`.
Pin that file out-of-band. Signature = integrity/origin relative to
the key, not truth of claims. Reports issued after a rotation
boundary under the old key, or inside a revocation compromise
window, must be rejected; pre-rotation/pre-compromise reports keep
verifying. Recovery evidence (`cli.py recovery`) must show
acknowledged writes present, duplicateSettlement=0 and stale leaders
fenced; two-VM evidence is not production HA and chassis/AZ
anti-affinity is not guaranteed.
