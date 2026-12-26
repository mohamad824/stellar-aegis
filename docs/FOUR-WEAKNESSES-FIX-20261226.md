<!-- docs-consistency: v1
status: current
commit: 9797949
timestamp: 2026-12-26T15:30:00+07:00
reproduction: npm test; npm run docs:check; node scripts/market-evidence.mjs
result: JS 573 pass / 0 fail / 31 skipped operator-run; pilot 0, independent reviewer 0, not production-ready
validation: operator-run
-->

# Four weaknesses fix — 26 Dec 2026

Operator-run. Pilot 0, independent reviewer 0, no security audit,
willingness-to-pay not measured, not production-ready. Production
HA is not proven; shared PostgreSQL is not proof of production HA.

## 1. Default permissive → strict + PostgreSQL mandatory where it matters

Local single-operator remains available and labelled (warned on
every evaluation); it is no longer reachable by omission in
multi-operator/production shapes:

- Multi-operator/strict approval evaluation (`evaluateFirewall`,
  `evaluatePolicy`) now requires a PostgreSQL-shared approval
  replay registry. File registries (one host only) and in-memory
  registries are refused (`POSTGRES_APPROVAL_REPLAY_REGISTRY_REQUIRED`
  / `policy.postgresApprovalReplayRegistry`); the async APIs
  (`evaluateFirewallAsync`, `evaluatePolicyAsync`) are the path.
- Production REST startup refuses file/SQLite/memory guards; only
  a branded PostgreSQL-shared guard (`AsyncDuplicateGuard` over
  `PostgresGuardStore`) starts. `reservePlanAsync` and
  `verifyBeforeSigningAsync` give the async guard identical
  reservation/rollback/gate semantics; guard failure is DO NOT SIGN.
- CLI `rest` wires `DATABASE_URL` to the PostgreSQL guard and
  refuses cleanly (exit 2) when the production gate rejects config.
- Strict mode is opt-in, not automatic; the unconfigured default
  is permissive single-operator (warned) for local/demo only.

## 2. Market validation — self-produced evidence, no fabrication

`node scripts/market-evidence.mjs` emits an honest scoreboard:
external counts stay pilot 0 / reviewer 0 / audit 0 / WTP
NOT_MEASURED, while self-produced evidence is measured: demo
time-to-first-value (operator-run simulation, ~0.6s locally),
pilot-kit completeness (10/10 artifacts present), WTP instrument
and self-service pilot readiness. CI success is explicitly not
counted as adoption. The next evidence step still requires a real
operator running the pilot kit and publishing the result.

## 3. PostgreSQL cross-host is not production HA

Label enforced in code messages, README/SECURITY, and the concept
gate: shared across hosts using the same PostgreSQL database;
not proof of production HA. No production-ready or HA claim.

## 4. Semantic gate beyond curation

Concept layer (`checkConceptClaims` in `src/claim-consistency.mjs`,
wired into `scripts/docs-consistency.mjs`): synonym normalization
(one machine/server/node/box → single-host, several servers →
multi-host, on-disk → file, shared database → postgres, highly
available → production HA, camelCase splitting) plus generic
subject+scope assertion checks per clause, including paraphrased
market/audit/WTP upgrades. Generated mutation fixtures
(`test/semantic-concept-gate.test.mjs`) swap subjects, host words
and scopes programmatically — every generated contradiction must
fail, canonical A/B/C and honest limits must pass. Still
rule-based concept matching: not NLP, not a formal proof that
every conceivable contradictory sentence is caught.
