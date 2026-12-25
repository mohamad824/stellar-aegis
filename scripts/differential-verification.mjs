#!/usr/bin/env node
// Differential verification: Praesidium decisions checked against
// independent sources, with every mismatch classified.
//
//   (a) Stellar SDK (@stellar/stellar-sdk StrKey + Operation.payment
//       amount parsing, stroop-exact via the XDR body) vs Praesidium
//       normalizePaymentInstruction / instructionWellFormed /
//       evaluatePolicy / stroopsOf, on deterministic vectors including
//       invalid inputs.
//   (b) reconcileIndependent vs a hand-authored ledger-fixture
//       expectation table (expectations written from the reconciliation
//       spec, not derived from the implementation).
//   (c) verifyVerifiableReceipt vs the separate Python verifier in
//       independent-validation/. The Python verifier implements
//       stellar-aegis/payment-receipt/v1 (length-prefixed fields); the
//       ecosystem receipt is stellar-praesidium/verifiable-receipt/v1
//       (canonical-JSON digest). The formats do not match, so this is
//       recorded NOT_COMPARABLE — probed by actually feeding an
//       ecosystem receipt to the Python CLI — never silently PASS.
//   (d) Optional --testnet: read back the existing SDP testnet payment
//       hash (docs/SDP-LIVE-DEPLOYMENT-20261225.md, ledger 6434451)
//       from Horizon testnet. Labelled REAL TESTNET. Network failure
//       is UNVERIFIED, never PASS. Off by default: no network.
//
// Every mismatch must carry a classification from the registry below
// (expected-divergence | bug | not-comparable) with a rationale.
// Exit is nonzero when any mismatch is unclassified.
//
// Usage:
//   node scripts/differential-verification.mjs [--json] [--write]
//        [--out <path>] [--testnet]
// --write writes docs/DIFFERENTIAL-VERIFICATION.json (or --out <path>).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as S from '@stellar/stellar-sdk';
import {
  normalizePaymentInstruction, instructionWellFormed, evaluatePolicy,
  reconcileIndependent, issueVerifiableReceipt, verifyVerifiableReceipt,
  stroopsOf,
} from '../src/ecosystem.mjs';

export const DIFF_KIND = 'stellar-praesidium/differential-verification/v1';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const addr = label => S.StrKey.encodeEd25519PublicKey(
  createHash('sha256').update(`praesidium-diff/${label}`).digest());
const VALID_DEST = addr('destination');
const VALID_ISSUER = addr('issuer');
const VALID_SENDER = addr('sender');
// Checksum-corrupted twin of VALID_DEST (last char flipped).
const CORRUPT_DEST = VALID_DEST.slice(0, -1)
  + (VALID_DEST.endsWith('A') ? 'B' : 'A');
const MUXED_DEST = S.StrKey.encodeMed25519PublicKey(
  Buffer.concat([createHash('sha256').update('praesidium-diff/muxed')
    .digest(), Buffer.alloc(8, 7)]));
// A syntactically valid secret seed (deterministic bytes; never a real
// key, never funded) to prove both sides reject it as a destination.
const SECRET_SEED = S.StrKey.encodeEd25519SecretSeed(
  createHash('sha256').update('praesidium-diff/not-a-real-key').digest());

const PERMISSIVE_POLICY = { version: 'diff-v1' }; // no caps/allowlists

// ---------------------------------------------------------------------
// Mismatch classification registry. A mismatch whose id is absent here
// is UNCLASSIFIED and fails the run. Rationales must stay honest: a
// divergence is "expected" only when a documented layer boundary
// explains it; otherwise it is a bug, however minor.
const STRKEY_LAYER = 'Ecosystem layer (normalize/policy) treats '
  + 'destination/asset as opaque identity strings; StrKey checksum '
  + 'validation lives in preflight (src/validate.mjs) and sentinel/'
  + 'signing-gate checks, not in ecosystem.mjs. Deployments must run '
  + 'preflight before signing; the ecosystem layer alone does not '
  + 'reject a malformed address.';
const STRICT_DECIMAL = 'Praesidium accepts only canonical decimal '
  + 'amounts (digits, optional 1-7 decimal places) and fails closed; '
  + 'the SDK amount parser (BigNumber) also accepts this form. '
  + 'Stricter acceptance is the safe direction.';
const INT64_CAP = 'BUG (low severity): stroopsOf/instructionWellFormed '
  + 'impose no int64 stroop ceiling, so an amount that can never '
  + 'settle on Stellar (>922337203685.4775807) passes the ecosystem '
  + 'layer when the operator policy sets no maxPerTransaction. '
  + 'Mitigation today: policy maxPerTransaction; the SDK/ledger '
  + 'reject it at submission. Not a double-pay risk.';
export const CLASSIFICATIONS = Object.freeze({
  'amount-scientific': { classification: 'expected-divergence', rationale: STRICT_DECIMAL },
  'amount-leading-space': { classification: 'expected-divergence', rationale: STRICT_DECIMAL },
  'amount-trailing-space': { classification: 'expected-divergence', rationale: STRICT_DECIMAL },
  'amount-plus-sign': { classification: 'expected-divergence', rationale: STRICT_DECIMAL },
  'amount-int64-overflow-1-stroop': { classification: 'bug', rationale: INT64_CAP },
  'amount-int64-overflow-huge': { classification: 'bug', rationale: INT64_CAP },
  'address-checksum-corrupt': { classification: 'expected-divergence', rationale: STRKEY_LAYER },
  'address-short-label': { classification: 'expected-divergence', rationale: STRKEY_LAYER },
  'address-lowercase': { classification: 'expected-divergence', rationale: STRKEY_LAYER },
  'address-muxed': { classification: 'expected-divergence',
    rationale: 'Muxed (M...) destinations are legitimate Stellar '
      + 'destinations; SDK isValidEd25519PublicKey rejects them while '
      + 'isValidMed25519PublicKey accepts. Praesidium treats the '
      + 'destination as an opaque string, so it accepts.' },
  'asset-issuer-invalid': { classification: 'expected-divergence', rationale: STRKEY_LAYER },
  'asset-code-too-long': { classification: 'expected-divergence', rationale: STRKEY_LAYER },
  'python-verifier-receipt-format': { classification: 'not-comparable',
    rationale: 'Python verifier implements stellar-aegis/payment-'
      + 'receipt/v1 (length-prefixed canonical fields); ecosystem '
      + 'receipt is stellar-praesidium/verifiable-receipt/v1 '
      + '(canonical-JSON digest). No shared format exists to compare; '
      + 'recorded NOT_COMPARABLE instead of claiming cross-verification.' },
});

// ---------------------------------------------------------------------
// (a) SDK vs Praesidium vectors.
function sdkAmount(amount) {
  try {
    const op = S.Operation.payment({ destination: VALID_DEST,
      asset: S.Asset.native(), amount });
    // SDK 17: body is OperationBodyPayment, amount is BigInt stroops.
    return { accept: true, stroops: op.body.paymentOp.amount.toString() };
  } catch (e) { return { accept: false, error: e.message.slice(0, 120) }; }
}
function praesidiumInstruction(patch) {
  try {
    const ins = normalizePaymentInstruction({
      externalSystem: 'differential', externalId: 'diff-vector',
      sender: VALID_SENDER, destination: VALID_DEST,
      asset: `USDC:${VALID_ISSUER}`, amount: '25', network: 'testnet',
      ...patch });
    const decision = evaluatePolicy(PERMISSIVE_POLICY, ins,
      { nowMs: 1_767_225_600_000 });
    return { accept: instructionWellFormed(ins)
        && decision.decision === 'ALLOW',
      wellFormed: instructionWellFormed(ins),
      policyDecision: decision.decision,
      stroops: stroopsOf(ins.amount)?.toString() ?? null };
  } catch (e) {
    return { accept: false, threw: e.message.slice(0, 120),
      stroops: stroopsOf(patch.amount ?? '25')?.toString() ?? null };
  }
}

const AMOUNT_VECTORS = [
  ['amount-one', '1'], ['amount-one-stroop', '0.0000001'],
  ['amount-seven-decimals', '25.0000001'],
  ['amount-leading-zeros', '01.50'],
  ['amount-int64-max', '922337203685.4775807'],
  ['amount-zero', '0'], ['amount-zero-decimal', '0.0000000'],
  ['amount-eight-decimals', '1.00000001'],
  ['amount-negative', '-5'], ['amount-alpha', 'abc'],
  ['amount-empty', ''], ['amount-thousands-separator', '1,000'],
  ['amount-nan', 'NaN'], ['amount-infinity', 'Infinity'],
  ['amount-scientific', '1e3'], ['amount-leading-space', ' 1'],
  ['amount-trailing-space', '1 '], ['amount-plus-sign', '+1'],
  ['amount-int64-overflow-1-stroop', '922337203685.4775808'],
  ['amount-int64-overflow-huge', '99999999999999999999'],
];
const ADDRESS_VECTORS = [
  ['address-valid', VALID_DEST],
  ['address-checksum-corrupt', CORRUPT_DEST],
  ['address-short-label', 'GSELLER'],
  ['address-lowercase', VALID_DEST.toLowerCase()],
  ['address-muxed', MUXED_DEST],
  ['address-secret-seed', SECRET_SEED],
  ['address-empty', ''],
];
const ASSET_VECTORS = [
  ['asset-valid', `USDC:${VALID_ISSUER}`, () => new S.Asset('USDC', VALID_ISSUER)],
  ['asset-native', 'XLM', () => S.Asset.native()],
  ['asset-issuer-invalid', 'USDC:GISSUER', () => new S.Asset('USDC', 'GISSUER')],
  ['asset-code-too-long', `TOOLONGCODE123:${VALID_ISSUER}`,
    () => new S.Asset('TOOLONGCODE123', VALID_ISSUER)],
];

function sdkVsPraesidium() {
  const vectors = [];
  const push = (id, kind, input, sdk, praesidium, stroopCompare) => {
    let match = sdk.accept === praesidium.accept;
    let detail = match ? 'accept/reject verdicts agree'
      : `SDK ${sdk.accept ? 'accepts' : 'rejects'}, Praesidium `
        + `${praesidium.accept ? 'accepts' : 'rejects'}`;
    if (match && stroopCompare && sdk.accept) {
      const equal = sdk.stroops === praesidium.stroops;
      detail += equal ? `; stroops agree (${sdk.stroops})`
        : `; STROOPS DIFFER sdk=${sdk.stroops} praesidium=${praesidium.stroops}`;
      match = equal;
    }
    vectors.push({ id, kind, input, sdk, praesidium,
      result: match ? 'MATCH' : 'MISMATCH', detail,
      ...(match ? {} : classify(id)) });
  };
  for (const [id, amount] of AMOUNT_VECTORS)
    push(id, 'amount', amount, sdkAmount(amount),
      praesidiumInstruction({ amount }), true);
  for (const [id, destination] of ADDRESS_VECTORS)
    push(id, 'address',
      // Never print a seed-shaped string, even a deterministic fake.
      id === 'address-secret-seed'
        ? 'S...(redacted deterministic test seed)' : destination,
      { accept: S.StrKey.isValidEd25519PublicKey(destination),
        med25519: S.StrKey.isValidMed25519PublicKey(destination),
        secretSeed: S.StrKey.isValidEd25519SecretSeed(destination) },
      praesidiumInstruction({ destination }), false);
  for (const [id, asset, mkSdk] of ASSET_VECTORS) {
    let sdk;
    try { mkSdk(); sdk = { accept: true }; }
    catch (e) { sdk = { accept: false, error: e.message.slice(0, 120) }; }
    push(id, 'asset', asset, sdk, praesidiumInstruction({ asset }), false);
  }
  return vectors;
}

function classify(id) {
  const entry = CLASSIFICATIONS[id];
  return entry
    ? { classification: entry.classification, rationale: entry.rationale }
    : { classification: 'unclassified',
        rationale: 'No registry entry; treat as a defect until reviewed.' };
}

// ---------------------------------------------------------------------
// (b) reconcileIndependent vs hand-authored fixture expectations.
// Expected statuses are written from the reconciliation spec:
// settled evidence must match destination/asset/stroop-exact amount;
// >1 settled = DUPLICATE_PAYOUT; failed evidence = FAILED_ON_LEDGER;
// UNKNOWN-only = UNRESOLVED_UNKNOWN; none = MISSING_EVIDENCE.
function reconciliationFixture() {
  const mkIns = id => normalizePaymentInstruction({
    externalSystem: 'differential', externalId: id, sender: VALID_SENDER,
    destination: VALID_DEST, asset: `USDC:${VALID_ISSUER}`, amount: '25',
    network: 'testnet' });
  const ev = (ins, patch = {}) => ({ paymentIdentity: ins.paymentIdentity,
    successful: true, destination: VALID_DEST,
    asset: `USDC:${VALID_ISSUER}`, amount: '25',
    txHash: 'a'.repeat(64), ledger: 6_434_451, operationIndex: 0,
    ...patch });
  const cases = [
    ['recon-settled-exact', ins => [ev(ins)], 'SETTLED_VERIFIED'],
    ['recon-settled-amount-format', ins => [ev(ins, { amount: '25.0000000' })],
      'SETTLED_VERIFIED'],
    ['recon-duplicate-payout', ins => [ev(ins), ev(ins,
      { txHash: 'b'.repeat(64) })], 'DUPLICATE_PAYOUT'],
    ['recon-wrong-destination', ins => [ev(ins, { destination: addr('other') })],
      'INCORRECT_DESTINATION'],
    ['recon-wrong-asset', ins => [ev(ins, { asset: 'XLM' })],
      'INCORRECT_ASSET'],
    ['recon-wrong-amount-one-stroop', ins => [ev(ins,
      { amount: '25.0000001' })], 'INCORRECT_AMOUNT'],
    ['recon-wrong-amount-unparsable', ins => [ev(ins, { amount: 'abc' })],
      'INCORRECT_AMOUNT'],
    ['recon-failed', ins => [ev(ins, { successful: false })],
      'FAILED_ON_LEDGER'],
    ['recon-unknown-only', ins => [{ paymentIdentity: ins.paymentIdentity,
      status: 'UNKNOWN' }], 'UNRESOLVED_UNKNOWN'],
    ['recon-missing-evidence', () => [], 'MISSING_EVIDENCE'],
    ['recon-failed-then-settled', ins => [ev(ins, { successful: false,
      txHash: 'c'.repeat(64) }), ev(ins)], 'SETTLED_VERIFIED'],
    ['recon-unknown-and-failed', ins => [
      { paymentIdentity: ins.paymentIdentity, status: 'UNKNOWN' },
      ev(ins, { successful: false })], 'FAILED_ON_LEDGER'],
    ['recon-keyed-by-idempotency-key', ins => [{ ...ev(ins),
      paymentIdentity: undefined, idempotencyKey: ins.idempotencyKey }],
      'SETTLED_VERIFIED'],
    ['recon-evidence-for-other-instruction', ins => [ev(ins,
      { paymentIdentity: 'f'.repeat(64) })], 'MISSING_EVIDENCE'],
  ];
  return cases.map(([id, mkEvidence, expected]) => {
    const ins = mkIns(id);
    const { rows } = reconcileIndependent([ins], mkEvidence(ins));
    const actual = rows[0].status;
    const match = actual === expected;
    return { id, expected, actual,
      result: match ? 'MATCH' : 'MISMATCH',
      detail: rows[0].detail, ...(match ? {} : classify(id)) };
  });
}

// ---------------------------------------------------------------------
// (c) Python independent verifier probe.
function pythonVerifierProbe() {
  const ins = normalizePaymentInstruction({
    externalSystem: 'differential', externalId: 'diff-receipt',
    sender: VALID_SENDER, destination: VALID_DEST,
    asset: `USDC:${VALID_ISSUER}`, amount: '25', network: 'testnet' });
  const evidence = { paymentIdentity: ins.paymentIdentity, successful: true,
    destination: VALID_DEST, asset: `USDC:${VALID_ISSUER}`, amount: '25',
    txHash: 'd'.repeat(64), ledger: 6_434_451, operationIndex: 0 };
  const receipt = issueVerifiableReceipt({ instruction: ins,
    reconciliation: { status: 'SETTLED_VERIFIED' },
    ledgerEvidence: evidence, issuedAtMs: 1_767_225_600_000 });
  const jsIntact = verifyVerifiableReceipt(receipt, evidence);
  const jsTampered = verifyVerifiableReceipt(
    { ...receipt, instructed: { ...receipt.instructed, amount: '2500' } },
    evidence);
  let formatsSource = '';
  try {
    formatsSource = readFileSync(join(ROOT,
      'independent-validation/verifier/independent-verifier/formats.py'),
      'utf8');
  } catch { /* recorded below via probe outcome */ }
  const pythonKnowsFormat = formatsSource
    .includes('stellar-praesidium/verifiable-receipt');
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-diff-'));
  const receiptPath = join(dir, 'receipt.json');
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2));
  const probe = spawnSync('python3', [join(ROOT,
    'independent-validation/verifier/independent-verifier/cli.py'),
    'receipt', receiptPath], { encoding: 'utf8', timeout: 20_000 });
  const pythonAvailable = !probe.error;
  return {
    id: 'python-verifier-receipt-format',
    status: 'NOT_COMPARABLE',
    receiptFormat: receipt.format,
    pythonVerifierFormat: 'stellar-aegis/payment-receipt/v1',
    pythonKnowsEcosystemFormat: pythonKnowsFormat,
    pythonAvailable,
    pythonExitCode: pythonAvailable ? probe.status : null,
    pythonOutput: pythonAvailable
      ? (probe.stdout || probe.stderr || '').trim().slice(0, 500) : null,
    pythonError: pythonAvailable ? null : String(probe.error?.message),
    jsVerifyIntact: jsIntact,
    jsVerifyTampered: jsTampered,
    ...classify('python-verifier-receipt-format'),
  };
}

// ---------------------------------------------------------------------
// (d) Optional REAL TESTNET read-back of the existing SDP payment.
export const SDP_TESTNET_LEDGER = 6_434_451;
export function sdpHashFromDocs() {
  try {
    const doc = readFileSync(join(ROOT,
      'docs/SDP-LIVE-DEPLOYMENT-20261225.md'), 'utf8');
    const hash = doc.match(/\b[0-9a-f]{64}\b/)?.[0] || null;
    const ledger = Number(doc.match(/ledger \*\*(\d+)\*\*/)?.[1]) || null;
    return { hash, ledger };
  } catch { return { hash: null, ledger: null }; }
}
async function testnetReadBack() {
  const { hash, ledger } = sdpHashFromDocs();
  const base = { id: 'sdp-testnet-readback', label: 'REAL TESTNET',
    txHash: hash, expectedLedger: ledger ?? SDP_TESTNET_LEDGER,
    source: 'docs/SDP-LIVE-DEPLOYMENT-20261225.md' };
  if (!hash) return { ...base, status: 'UNVERIFIED',
    detail: 'No tx hash found in SDP deployment doc; not verified.' };
  try {
    const res = await fetch(
      `https://horizon-testnet.stellar.org/transactions/${hash}`,
      { signal: AbortSignal.timeout(10_000),
        headers: { accept: 'application/json' } });
    if (!res.ok) return { ...base, status: 'UNVERIFIED',
      detail: `Horizon testnet HTTP ${res.status}; not verified.` };
    const tx = await res.json();
    const ok = tx.successful === true
      && tx.ledger === base.expectedLedger && tx.hash === hash;
    return { ...base, status: ok ? 'PASS' : 'MISMATCH',
      horizonSuccessful: tx.successful ?? null,
      horizonLedger: tx.ledger ?? null,
      detail: ok ? 'Horizon testnet confirms successful tx at the '
          + 'documented ledger.'
        : 'Horizon testnet record differs from the documented claim.',
      ...(ok ? {} : classify(base.id)) };
  } catch (e) {
    return { ...base, status: 'UNVERIFIED',
      detail: `Network failure (${e.message}); UNVERIFIED, not PASS.` };
  }
}

function environment() {
  let commit = 'unknown';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'],
      { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch { /* recorded honestly as unknown */ }
  let sdkVersion = 'unknown';
  try {
    sdkVersion = JSON.parse(readFileSync(join(ROOT,
      'node_modules/@stellar/stellar-sdk/package.json'), 'utf8')).version;
  } catch { /* recorded honestly as unknown */ }
  return { commit, node: process.version,
    stellarSdk: sdkVersion,
    timestamp: new Date().toISOString(),
    reproductionCommand: 'npm run verify:differential -- --json' };
}

export async function runDifferential({ testnet = false } = {}) {
  const sdkVectors = sdkVsPraesidium();
  const reconCases = reconciliationFixture();
  const python = pythonVerifierProbe();
  const testnetResult = testnet ? await testnetReadBack()
    : { id: 'sdp-testnet-readback', label: 'REAL TESTNET',
        status: 'SKIPPED',
        detail: 'Not run (no network by default); pass --testnet.' };
  const mismatches = [
    ...sdkVectors.filter(v => v.result === 'MISMATCH')
      .map(v => ({ id: v.id, section: 'sdk-vs-praesidium',
        classification: v.classification, detail: v.detail,
        rationale: v.rationale })),
    ...reconCases.filter(v => v.result === 'MISMATCH')
      .map(v => ({ id: v.id, section: 'reconciliation-fixture',
        classification: v.classification, detail: v.detail,
        rationale: v.rationale })),
    ...(python.status === 'NOT_COMPARABLE'
      ? [{ id: python.id, section: 'python-verifier',
          classification: python.classification,
          detail: `status NOT_COMPARABLE (${python.receiptFormat} vs `
            + `${python.pythonVerifierFormat})`,
          rationale: python.rationale }] : []),
    ...(testnetResult.status === 'MISMATCH'
      ? [{ id: testnetResult.id, section: 'testnet-readback',
          classification: testnetResult.classification,
          detail: testnetResult.detail,
          rationale: testnetResult.rationale }] : []),
  ];
  const byClassification = {};
  for (const m of mismatches)
    byClassification[m.classification] =
      (byClassification[m.classification] || 0) + 1;
  const unclassified = byClassification.unclassified || 0;
  const totalVectors = sdkVectors.length + reconCases.length;
  return {
    kind: DIFF_KIND,
    evidenceType: 'DIFFERENTIAL',
    disclaimer: 'SDK vectors and fixture expectations are independent '
      + 'of the ecosystem implementation; the Python verifier format '
      + 'does not match the ecosystem receipt format (NOT_COMPARABLE, '
      + 'not PASS); testnet read-back is REAL TESTNET only when '
      + '--testnet is passed and Horizon answers.',
    environment: environment(),
    sections: {
      sdkVsPraesidium: { vectors: sdkVectors },
      reconciliationFixture: { cases: reconCases },
      pythonVerifier: python,
      testnetReadBack: testnetResult,
    },
    mismatches,
    summary: {
      totalVectors,
      matches: totalVectors
        - mismatches.filter(m => m.section !== 'python-verifier'
            && m.section !== 'testnet-readback').length,
      mismatches: mismatches.length,
      byClassification,
      unclassified,
    },
    verdict: unclassified ? 'FAIL' : 'PASS',
  };
}

function printSummary(report) {
  const s = report.summary;
  console.log(`Differential verification: ${report.verdict} `
    + `(${s.matches}/${s.totalVectors} vectors match, `
    + `${s.mismatches} classified mismatches, `
    + `${s.unclassified} unclassified)`);
  for (const m of report.mismatches)
    console.log(`  [${m.classification}] ${m.section}/${m.id}: ${m.detail}`);
  console.log(`  python verifier: `
    + `${report.sections.pythonVerifier.status}`);
  console.log(`  testnet read-back (${report.sections.testnetReadBack.label}): `
    + `${report.sections.testnetReadBack.status} — `
    + `${report.sections.testnetReadBack.detail}`);
}

async function main(argv) {
  const args = new Set(argv);
  const opt = name => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : null;
  };
  const report = await runDifferential({ testnet: args.has('--testnet') });
  if (args.has('--write')) {
    const out = opt('--out') || join(ROOT,
      'docs/DIFFERENTIAL-VERIFICATION.json');
    writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
    console.error(`wrote ${out}`);
  }
  if (args.has('--json')) console.log(JSON.stringify(report, null, 2));
  else printSummary(report);
  process.exit(report.summary.unclassified ? 1 : 0);
}

if (process.argv[1]
    && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2));
}
