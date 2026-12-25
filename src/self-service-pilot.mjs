// Self-service pilot recovery check — Stellar Praesidium.
//
// An operator brings their OWN transaction hash(es) (or a CSV of them)
// and gets a recovery report: CONFIRMED / FAILED / UNKNOWN / HOLD,
// decided read-only from Horizon. This is the self-service on-ramp to
// a pilot; running it is NOT a pilot. Pilot count stays 0 until a real
// operator runs Praesidium before their own signer on a real payout
// and publishes the ledger hash.
//
// Fail-closed rules, no exceptions:
//   * --network is explicit (testnet|public); there is no silent default.
//   * Invalid hash input and secret keys (S...) are refused, never fetched.
//   * Horizon 404 = UNKNOWN / NOT_FOUND: the tx may exist on the other
//     network, may not have propagated, or may never have been submitted.
//     Never blind-retry on a 404.
//   * Timeout / network error / non-404 Horizon error = UNKNOWN + HOLD.
//   * A successful tx whose operations do not match the expected
//     destination/amount/asset = HOLD (mismatch), never CONFIRMED.
//   * safeToRetry is false in every outcome: reissue is a separate,
//     explicit decision after diagnosis, never automatic here.
// No custody, no keys, nothing signed, nothing submitted.
import { fetchWithTimeout, HORIZON_UNAVAILABLE_LABEL } from './horizon.mjs';

export const SELF_SERVICE_PILOT_NETWORKS = ['testnet', 'public'];
export const SELF_SERVICE_HORIZON_BASES = {
  testnet: 'https://horizon-testnet.stellar.org',
  public: 'https://horizon.stellar.org',
};
export const SELF_SERVICE_PILOT_LABEL =
  'operator-run self-service recovery check (read-only Horizon lookup); '
  + 'not a pilot, not a customer, pilot 0 until a real operator '
  + 'publishes a real payout gated by Praesidium';

const HASH_RE = /^[0-9a-fA-F]{64}$/;
const SECRET_RE = /^S[A-Z2-7]{55}$/;
const ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;

function refuseSecret(value, where) {
  if (typeof value === 'string' && SECRET_RE.test(value.trim()))
    throw new Error(`${where}: secret key refused — keys never enter Praesidium; `
      + 'this tool only reads public ledger data by transaction hash');
}

export function assertExplicitPilotNetwork(network) {
  if (network == null || network === '')
    throw new Error('network is required and must be explicit: '
      + '--network testnet|public (no silent default; checking a hash on '
      + 'the wrong network would report a false NOT_FOUND)');
  const n = String(network).trim().toLowerCase();
  if (!SELF_SERVICE_PILOT_NETWORKS.includes(n))
    throw new Error(`network must be testnet|public, got "${network}"`);
  return n;
}

export function validatePilotHash(hash, where = 'hash') {
  refuseSecret(hash, where);
  const h = String(hash ?? '').trim().toLowerCase();
  if (!HASH_RE.test(h))
    throw new Error(`${where}: invalid transaction hash `
      + '(expected exactly 64 hex characters)');
  return h;
}

// Decimal amount -> stroops (BigInt, exact). Stellar amounts carry at
// most 7 decimal places; more precision is refused, never rounded.
export function amountToStroops(amount, where = 'amount') {
  const s = String(amount ?? '').trim();
  const m = s.match(/^(\d+)(?:\.(\d{1,7}))?$/);
  if (!m) throw new Error(`${where}: invalid amount "${amount}" `
    + '(expected a positive decimal with at most 7 decimal places)');
  const stroops = BigInt(m[1]) * 10_000_000n
    + BigInt((m[2] ?? '').padEnd(7, '0') || '0');
  if (stroops <= 0n) throw new Error(`${where}: amount must be positive`);
  return stroops;
}

function normalizeExpectedAsset(asset, where = 'expected_asset') {
  if (asset == null || String(asset).trim() === '') return null;
  refuseSecret(asset, where);
  const s = String(asset).trim();
  if (/^xlm$/i.test(s) || /^native$/i.test(s)) return 'XLM';
  const m = s.match(/^([A-Za-z0-9]{1,12})(?::([GC][A-Z2-7]{55}))?$/);
  if (!m) throw new Error(`${where}: invalid asset "${asset}" `
    + '(expected XLM, CODE, or CODE:ISSUER)');
  return m[2] ? `${m[1]}:${m[2]}` : m[1];
}

export function normalizePilotInput(input = {}, where = 'input') {
  for (const [k, v] of Object.entries(input)) refuseSecret(v, `${where}.${k}`);
  const hash = validatePilotHash(input.hash ?? input.tx_hash ?? input.txHash,
    `${where}.hash`);
  const destination = input.expected_destination ?? input.expectedDestination
    ?? input.destination ?? null;
  let expectedDestination = null;
  if (destination != null && String(destination).trim() !== '') {
    expectedDestination = String(destination).trim();
    refuseSecret(expectedDestination, `${where}.expected_destination`);
    if (!ADDRESS_RE.test(expectedDestination))
      throw new Error(`${where}.expected_destination: invalid Stellar `
        + 'address (expected a 56-character G... or C... address)');
  }
  const amount = input.expected_amount ?? input.expectedAmount
    ?? input.amount ?? null;
  const expectedAmount = (amount == null || String(amount).trim() === '')
    ? null : String(amount).trim();
  if (expectedAmount != null) amountToStroops(expectedAmount,
    `${where}.expected_amount`);
  const expectedAsset = normalizeExpectedAsset(
    input.expected_asset ?? input.expectedAsset ?? input.asset,
    `${where}.expected_asset`);
  return { hash, expectedDestination, expectedAmount, expectedAsset };
}

// Minimal CSV reader: header row required, quoted fields supported,
// CRLF tolerated. Columns: hash (required), expected_destination,
// expected_amount, expected_asset (all optional). Unknown columns and
// duplicate hashes are refused fail-closed rather than silently dropped.
export function parsePilotCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const src = String(text ?? '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (quoted) throw new Error('csv: unterminated quoted field');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const lines = rows.filter(r => r.some(f => f.trim() !== ''));
  if (!lines.length) throw new Error('csv: empty file (header row required)');
  const header = lines[0].map(h => h.trim().toLowerCase());
  const allowed = ['hash', 'expected_destination', 'expected_amount',
    'expected_asset'];
  for (const h of header)
    if (!allowed.includes(h))
      throw new Error(`csv: unknown column "${h}" (allowed: ${allowed.join(', ')})`);
  if (!header.includes('hash'))
    throw new Error('csv: header must include a "hash" column');
  const inputs = [];
  const seen = new Set();
  lines.slice(1).forEach((cells, i) => {
    if (cells.length > header.length)
      throw new Error(`csv row ${i + 2}: ${cells.length} fields for `
        + `${header.length} columns`);
    const obj = {};
    header.forEach((h, j) => { obj[h] = (cells[j] ?? '').trim(); });
    const input = normalizePilotInput(obj, `csv row ${i + 2}`);
    if (seen.has(input.hash))
      throw new Error(`csv row ${i + 2}: duplicate hash ${input.hash} refused`);
    seen.add(input.hash);
    inputs.push(input);
  });
  if (!inputs.length) throw new Error('csv: no data rows');
  return inputs;
}

// Payment-like operations an expected payout can match. Trading-offer
// and other operation types are never treated as payout evidence.
function paymentOperations(operations) {
  const out = [];
  for (const op of operations ?? []) {
    if (op.type === 'payment' || op.type === 'path_payment_strict_receive'
        || op.type === 'path_payment_strict_send') {
      out.push({
        type: op.type,
        destination: op.to ?? null,
        amount: op.amount ?? null,
        asset: op.asset_type === 'native' ? 'XLM'
          : `${op.asset_code}:${op.asset_issuer}`,
        assetCode: op.asset_type === 'native' ? 'XLM' : op.asset_code,
      });
    } else if (op.type === 'create_account') {
      out.push({
        type: op.type,
        destination: op.account ?? null,
        amount: op.starting_balance ?? null,
        asset: 'XLM', assetCode: 'XLM',
      });
    }
  }
  return out;
}

function opMatchesExpected(op, input) {
  if (input.expectedDestination
      && op.destination !== input.expectedDestination) return false;
  if (input.expectedAmount != null) {
    try {
      if (amountToStroops(op.amount) !== amountToStroops(input.expectedAmount))
        return false;
    } catch { return false; }
  }
  if (input.expectedAsset) {
    const ok = input.expectedAsset.includes(':')
      ? op.asset === input.expectedAsset
      : op.assetCode === input.expectedAsset;
    if (!ok) return false;
  }
  return true;
}

const baseEntry = (input, network) => ({
  hash: input.hash,
  network,
  expected: {
    destination: input.expectedDestination,
    amount: input.expectedAmount,
    asset: input.expectedAsset,
  },
  safeToRetry: false,
  signed: false,
  submitted: false,
  custody: 'none',
});

async function checkOne(input, { network, base, fetchFn, timeoutMs }) {
  const entry = baseEntry(input, network);
  let txRes;
  try {
    txRes = await fetchWithTimeout(fetchFn,
      `${base}/transactions/${input.hash}`, { timeoutMs });
  } catch (e) {
    return { ...entry, status: 'UNKNOWN', outcome: 'HORIZON_UNAVAILABLE',
      decision: 'HOLD', label: HORIZON_UNAVAILABLE_LABEL,
      detail: `Horizon lookup failed (${e.message}); outcome is UNKNOWN — `
        + 'do not retry or reissue until the ledger answers.' };
  }
  if (txRes.status === 404) {
    return { ...entry, status: 'UNKNOWN', outcome: 'NOT_FOUND',
      decision: 'HOLD', httpStatus: 404,
      detail: `Horizon ${network} has no transaction ${input.hash} (404). `
        + 'That is UNKNOWN, not proof of failure: wrong network, not yet '
        + 'propagated, or never submitted are all possible. Do not '
        + 'blind-retry; verify the network and hash first.' };
  }
  if (!txRes.ok) {
    return { ...entry, status: 'UNKNOWN', outcome: 'HORIZON_ERROR',
      decision: 'HOLD', httpStatus: txRes.status ?? null,
      label: HORIZON_UNAVAILABLE_LABEL,
      detail: `Horizon HTTP ${txRes.status}; no data substituted, outcome `
        + 'UNKNOWN — hold, do not retry or reissue.' };
  }
  let tx;
  try { tx = await txRes.json(); } catch {
    return { ...entry, status: 'UNKNOWN', outcome: 'HORIZON_BAD_RESPONSE',
      decision: 'HOLD', label: HORIZON_UNAVAILABLE_LABEL,
      detail: 'Horizon returned unparseable JSON; outcome UNKNOWN — hold.' };
  }
  const ledger = tx.ledger ?? null;
  const createdAt = tx.created_at ?? null;
  if (tx.successful === false) {
    return { ...entry, status: 'FAILED', outcome: 'FAILED_ON_LEDGER',
      decision: 'DIAGNOSE_BEFORE_REISSUE', ledger, createdAt,
      detail: `Transaction is on ledger ${ledger} and FAILED. The payout `
        + 'did not settle; diagnose the operation result codes before any '
        + 'reissue — never blind-retry.' };
  }
  if (tx.successful !== true) {
    return { ...entry, status: 'UNKNOWN', outcome: 'AMBIGUOUS_TX_STATE',
      decision: 'HOLD', ledger, createdAt,
      detail: 'Horizon transaction carries no boolean successful flag; '
        + 'outcome UNKNOWN — hold, do not retry or reissue.' };
  }
  // Successful tx: expected fields are verified against its operations.
  // If operations cannot be read, a match cannot be claimed.
  let ops = [];
  try {
    const opsRes = await fetchWithTimeout(fetchFn,
      `${base}/transactions/${input.hash}/operations?limit=200`,
      { timeoutMs });
    if (!opsRes.ok) throw new Error(`Horizon HTTP ${opsRes.status}`);
    const body = await opsRes.json();
    ops = body?._embedded?.records ?? body?.records ?? [];
    if (!Array.isArray(ops)) throw new Error('operations payload malformed');
  } catch (e) {
    return { ...entry, status: 'UNKNOWN', outcome: 'OPERATIONS_UNAVAILABLE',
      decision: 'HOLD', ledger, createdAt, label: HORIZON_UNAVAILABLE_LABEL,
      detail: `Transaction succeeded on ledger ${ledger} but its operations `
        + `could not be read (${e.message}); expected destination/amount/`
        + 'asset are UNVERIFIED — hold, do not mark paid yet.' };
  }
  const payments = paymentOperations(ops);
  const hasExpectation = input.expectedDestination || input.expectedAmount
    || input.expectedAsset;
  if (hasExpectation && !payments.some(op => opMatchesExpected(op, input))) {
    return { ...entry, status: 'HOLD', outcome: 'EXPECTED_MISMATCH',
      decision: 'HOLD', ledger, createdAt, observedPayments: payments,
      detail: 'Transaction succeeded but no payment operation matches the '
        + 'expected destination/amount/asset. HOLD: do not mark this payout '
        + 'paid and do not reissue until a human reconciles the mismatch.' };
  }
  return { ...entry, status: 'CONFIRMED', outcome: 'CONFIRMED_ON_LEDGER',
    decision: 'DO_NOT_REISSUE', ledger, createdAt,
    observedPayments: payments,
    detail: `Transaction succeeded on ledger ${ledger}`
      + (hasExpectation
        ? ' and a payment operation matches the expected '
          + 'destination/amount/asset.'
        : ' (no expected destination/amount/asset supplied, so only the '
          + 'transaction outcome is confirmed, not the payout terms).')
      + ' Do not reissue.' };
}

export async function runSelfServicePilot({
  inputs, hashes, network, fetchFn = fetch, timeoutMs = 8000,
  now = () => new Date(),
} = {}) {
  const net = assertExplicitPilotNetwork(network);
  const normalized = (inputs ?? (hashes ?? []).map(h => ({ hash: h })))
    .map((input, i) => (input && 'expectedDestination' in input
      ? normalizePilotInput({
          hash: input.hash,
          expected_destination: input.expectedDestination,
          expected_amount: input.expectedAmount,
          expected_asset: input.expectedAsset,
        }, `input ${i + 1}`)
      : normalizePilotInput(input, `input ${i + 1}`)));
  if (!normalized.length)
    throw new Error('no transaction hash supplied (--hash <64hex> or --csv file)');
  const seen = new Set();
  for (const input of normalized) {
    if (seen.has(input.hash))
      throw new Error(`duplicate hash ${input.hash} refused`);
    seen.add(input.hash);
  }
  const base = SELF_SERVICE_HORIZON_BASES[net];
  const entries = [];
  for (const input of normalized)
    entries.push(await checkOne(input,
      { network: net, base, fetchFn, timeoutMs }));
  const summary = { total: entries.length, CONFIRMED: 0, FAILED: 0,
    UNKNOWN: 0, HOLD: 0 };
  for (const e of entries) summary[e.status]++;
  return {
    kind: 'stellar-praesidium-self-service-pilot-report',
    version: 1,
    generatedAt: now().toISOString(),
    network: net,
    horizonBase: base,
    label: SELF_SERVICE_PILOT_LABEL,
    pilot: 0,
    custody: 'none',
    signed: false,
    submitted: false,
    summary,
    entries,
  };
}

export function formatSelfServicePilotMarkdown(report) {
  const lines = [
    '# Self-service pilot recovery report — Stellar Praesidium',
    '',
    `Generated: ${report.generatedAt} · Network: **${report.network}** `
      + `· Horizon: ${report.horizonBase}`,
    '',
    `> ${report.label}. Read-only lookup: nothing was signed or `
      + 'submitted, no keys were used, custody is none.',
    '',
    `Summary: ${report.summary.total} checked — `
      + `${report.summary.CONFIRMED} CONFIRMED, ${report.summary.FAILED} `
      + `FAILED, ${report.summary.UNKNOWN} UNKNOWN, ${report.summary.HOLD} HOLD.`,
    '',
    '| Hash | Status | Outcome | Decision | Ledger |',
    '|---|---|---|---|---|',
    ...report.entries.map(e => `| \`${e.hash}\` | ${e.status} | `
      + `${e.outcome} | ${e.decision} | ${e.ledger ?? '—'} |`),
    '',
  ];
  for (const e of report.entries) {
    lines.push(`## ${e.hash}`, '',
      `- Status: **${e.status}** (${e.outcome}) — decision: ${e.decision}; `
        + 'safe to blind-retry: **no**',
      `- Expected: destination ${e.expected.destination ?? '(not supplied)'}, `
        + `amount ${e.expected.amount ?? '(not supplied)'}, `
        + `asset ${e.expected.asset ?? '(not supplied)'}`,
      `- ${e.detail}`, '');
  }
  lines.push('UNKNOWN and HOLD are fail-closed states: investigate by hash, '
    + 'never blind-retry. A report from this tool is not a pilot; pilot '
    + 'count stays 0 until a real operator publishes a real payout gated '
    + 'by Praesidium before their own signer.', '');
  return lines.join('\n');
}
