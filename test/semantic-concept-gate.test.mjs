// Semantic gate V3 + market evidence + async PG guard wiring
// (26 Dec 2026). Mutation fixtures are GENERATED: synonym swaps,
// subject swaps and scope swaps over canonical templates, so a
// contradiction cannot escape by rewording alone. Still rule-based
// concept matching — not NLP, not formal proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkConceptClaims, normalizeClaimConcepts }
  from '../src/claim-consistency.mjs';
import { marketScoreboard } from '../scripts/market-evidence.mjs';
import { reservePlanAsync } from '../src/engines/guard.mjs';
import { verifyBeforeSigningAsync } from '../src/engines/planner.mjs';

const HOST_WORDS = ['host', 'machine', 'server', 'node', 'box'];
const PG_SUBJECTS = ['PostgreSQL-backed signed authorization',
  'the shared database authorization registry',
  'database-backed burn registry', 'Postgres approval replay registry'];
const FILE_SUBJECTS = ['file-backed signed authorization',
  'the on-disk burn registry', 'local file authorization registry'];

test('concept gate: generated paraphrase mutations all fail', () => {
  const bad = [];
  for (const subj of PG_SUBJECTS)
    for (const host of HOST_WORDS) {
      bad.push(`${subj} runs on a single ${host} only.`);
      bad.push(`${subj} is confined to one ${host}, not multi-host.`);
    }
  for (const subj of FILE_SUBJECTS)
    for (const host of HOST_WORDS) {
      bad.push(`${subj} is shared across ${host === 'box' ? 'boxes' : host + 's'}.`);
      bad.push(`${subj} works across several ${host === 'box' ? 'boxes' : host + 's'}.`);
    }
  bad.push(
    'Signed authorization is single-host only, not multi-host.',
    'The burn registry ceiling is one machine.',
    'In-memory authorization is shared across hosts.',
    'The platform is highly available and guaranteed.',
    'Production HA is proven.',
    'Failover is battle tested and ready.',
    'Strict mode is automatic.',
    'Strict is on by default for every deployment.',
    'Marketplace operators are using Praesidium in production use.',
    'Praesidium was audited by an external firm.',
    'Willingness to pay measured at $200 per month.',
  );
  for (const text of bad)
    assert.ok(checkConceptClaims('fixture', text).length > 0,
      `mutation escaped: ${text}`);
});

test('concept gate: canonical A/B/C + honest limits pass', () => {
  const good = [
    'A. In-memory unsigned authorization is single-process only.',
    'B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host.',
    'C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; not proof of production HA.',
    'Strict mode is opt-in, not automatic; the unconfigured default is permissive single-operator (warned).',
    'Pilot 0, independent reviewer 0, no security audit, willingness-to-pay not measured, not production-ready.',
    'Production HA is not proven and automated failover is not a production HA guarantee.',
    'Historical: previously the burn registry was single-host only.',
  ];
  for (const text of good)
    assert.deepEqual(checkConceptClaims('fixture', text), [], text);
  assert.match(normalizeClaimConcepts('PostgreSQL FileSigningAuthorizationRegistry'),
    /postgres file authorization/);
});

test('market evidence: self-produced readiness, external counts stay zero', async () => {
  const board = await marketScoreboard();
  assert.equal(board.externalEvidence.pilotOperators, 0);
  assert.equal(board.externalEvidence.independentReviewers, 0);
  assert.equal(board.externalEvidence.securityAudits, 0);
  assert.equal(board.externalEvidence.willingnessToPay, 'NOT_MEASURED');
  assert.equal(board.selfProducedEvidence.pilotKitComplete, true);
  assert.equal(board.selfProducedEvidence.timeToFirstValueDemo.demoCompleted, true);
  assert.ok(board.selfProducedEvidence.timeToFirstValueDemo.ms > 0);
  assert.match(board.honestLimit, /not production-ready/);
});

test('reservePlanAsync + gate async: rollback and guard failure fail closed', async () => {
  const plan = { steps: [{ step: 1, action: 'sender_reissues_payments',
    payments: [
      { destination: 'G' + 'A'.repeat(55), asset: 'XLM', amount: '1',
        sender: 'G' + 'S'.repeat(55), idempotencyKey: 'a1' },
      { destination: 'G' + 'B'.repeat(55), asset: 'XLM', amount: '2',
        sender: 'G' + 'S'.repeat(55), idempotencyKey: 'a2' },
    ] }] };
  let n = 0; const released = [];
  const guard = {
    async reserve() {
      n++;
      return n === 1
        ? { reserved: true, reservationId: 'r1' }
        : { reserved: false, detail: 'duplicate' };
    },
    async release(id) { released.push(id); return { released: true }; },
    async check() { throw new Error('db down'); },
    async getReservation() { return null; },
  };
  const r = await reservePlanAsync(plan, guard);
  assert.equal(r.reserved, false);
  assert.deepEqual(r.rolledBack, ['r1']);
  assert.deepEqual(released, ['r1']);
  const gate = await verifyBeforeSigningAsync(plan,
    { guard, reservationIds: ['r1'] });
  assert.equal(gate.ok, false);
  assert.match(gate.warning, /DO NOT SIGN/);
});
