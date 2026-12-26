// Independent evidence verifier (Fase 7) — pure, browser-compatible,
// no trust in the exporter and no network. Classifies evidence as
// VERIFIED / INVALID / INCOMPLETE / EXPIRED / UNVERIFIED / UNANCHORED.
// Internally consistent evidence without an externally anchored head
// is UNANCHORED, never VERIFIED: a fully rewritten bundle passes every
// internal check. Reports
// head hash, binding, ledger-evidence references and network.
//
// Honest limit, stated in every result: VERIFIED means the exported
// evidence is internally consistent, complete against its declared
// head/count, correctly bound and fresh. An internal receipt is NOT
// proof of payment — payment proof is the ledger transaction itself,
// which the verifier lists (hash/ledger/operation + Horizon/explorer
// links) for independent checking. A rewritten-everything bundle is
// only caught against an externally anchored head/count.
import { verifyChain, GENESIS_HASH } from './chain.mjs';
import { verifyReceipt, ReceiptReplayRegistry } from './evidence-receipt.mjs';
import { sha256Hex } from './sha256.mjs';

export const VERIFIER_STATUSES =
  ['VERIFIED', 'INVALID', 'INCOMPLETE', 'EXPIRED', 'UNVERIFIED', 'UNANCHORED'];
export const NETWORK_PASSPHRASES = Object.freeze({
  public: 'Public Global Stellar Network ; September 2015',
  testnet: 'Test SDF Network ; September 2015',
});
const DISCLAIMER = 'Internal receipt/chain integrity only — NOT proof of '
  + 'payment. Verify each ledger hash independently on Horizon/explorer. '
  + 'A fully rewritten bundle is only caught against an externally '
  + 'anchored head/count.';
const encoder = new TextEncoder();
function digestParts(parts) {
  const chunks = [];
  for (const part of parts) {
    const bytes = encoder.encode(String(part));
    const len = new Uint8Array(8);
    new DataView(len.buffer).setBigUint64(0, BigInt(bytes.length));
    chunks.push(len, bytes);
  }
  const out = new Uint8Array(chunks.reduce((n, b) => n + b.length, 0));
  let off = 0; for (const b of chunks) { out.set(b, off); off += b.length; }
  return sha256Hex(out);
}
export const evidenceGenesisDigest = network =>
  digestParts(['stellar-aegis/evidence-chain/v1/genesis', network]);
export const evidenceChainDigest = (network, seq, prev, receiptDigest) =>
  digestParts(['stellar-aegis/evidence-chain/v1/entry', network,
    String(seq), prev, receiptDigest]);

const networkName = passphrase =>
  Object.entries(NETWORK_PASSPHRASES).find(([, v]) => v === passphrase)?.[0]
  ?? (passphrase ? 'custom' : null);
const ledgerRef = (network, hash, ledger, operationIndex) => hash ? {
  hash, ledger: ledger ?? null, operationIndex: operationIndex ?? null,
  network,
  horizon: network === 'testnet'
    ? `https://horizon-testnet.stellar.org/transactions/${hash}`
    : network === 'public'
      ? `https://horizon.stellar.org/transactions/${hash}` : null,
  explorer: network === 'testnet' || network === 'public'
    ? `https://stellar.expert/explorer/${network}/tx/${hash}` : null,
} : null;

function result(status, fields) {
  return { status, ok: status === 'VERIFIED', disclaimer: DISCLAIMER,
    headHash: null, count: null, network: null, binding: [],
    ledgerEvidence: [], checks: {}, errors: [], warnings: [], ...fields };
}

// Build a chained evidence bundle from sealed receipts (exporter side,
// mirror of Rust build_evidence_bundle).
export function buildEvidenceBundle(receipts, { network = 'testnet',
  exportedAtMs = Date.now() } = {}) {
  if (!Number.isFinite(exportedAtMs) || exportedAtMs < 0)
    throw new TypeError('buildEvidenceBundle requires a finite exportedAtMs');
  const passphrase = NETWORK_PASSPHRASES[network] ?? network;
  let prev = evidenceGenesisDigest(passphrase);
  const entries = receipts.map((receipt, seq) => {
    const chainDigest = evidenceChainDigest(
      passphrase, seq, prev, receipt.integrityDigest);
    const entry = { seq, prevDigest: prev, chainDigest, receipt };
    prev = chainDigest; return entry;
  });
  return { format: 'stellar-aegis/evidence-bundle/v1', network: passphrase,
    exportedAtMs, receiptCount: receipts.length, headDigest: prev,
    receipts: entries };
}

function verifyBundle(doc, opts) {
  const errors = [], warnings = [], binding = [], ledgerEvidence = [];
  const network = networkName(doc.network);
  const entries = Array.isArray(doc.receipts) ? doc.receipts : null;
  if (!doc.network || !entries)
    return result('INCOMPLETE', { network, errors: ['bundle missing network/receipts'] });
  if (opts.expectedNetwork) {
    const want = NETWORK_PASSPHRASES[opts.expectedNetwork] ?? opts.expectedNetwork;
    if (doc.network !== want) errors.push(
      `network mismatch: evidence bound to ${network}, expected ${opts.expectedNetwork}`);
  }
  // Parity with the Rust kernel verifier (rust/src/evidence.rs
  // verify_entries): an empty bundle is missing evidence, never
  // VERIFIED; declared count/head/export time are required and
  // well-formed; the anchored count is exact, not a floor.
  if (!entries.length)
    return result('INCOMPLETE', { network, count: 0,
      headHash: doc.headDigest ?? null,
      errors: ['evidence contains no receipts (missing evidence)'] });
  if (entries.length > 100000)
    errors.push('evidence contains too many receipts');
  if (!Number.isInteger(doc.receiptCount) || doc.receiptCount !== entries.length)
    errors.push(`receiptCount ${doc.receiptCount} != actual ${entries.length} (missing/extra entries)`);
  if (!Number.isFinite(doc.exportedAtMs) || doc.exportedAtMs < 0)
    errors.push('exportedAtMs must be a non-negative timestamp');
  else if (doc.exportedAtMs > opts.nowMs + 60000)
    errors.push('exportedAtMs is in the future (inconsistent timestamps)');
  if (!/^[0-9a-f]{64}$/.test(doc.headDigest || ''))
    errors.push('headDigest is not a 64-char lowercase hex SHA-256 digest');
  if (opts.expectedCount != null && entries.length < opts.expectedCount)
    return result('INCOMPLETE', { network, count: entries.length,
      headHash: doc.headDigest ?? null,
      errors: [`only ${entries.length} of expected ${opts.expectedCount} receipts present (truncated)`] });
  if (opts.expectedCount != null && entries.length > opts.expectedCount)
    errors.push(`receipt count ${entries.length} does not match externally anchored count ${opts.expectedCount} (extra entries)`);
  let prev = evidenceGenesisDigest(doc.network);
  const registry = new ReceiptReplayRegistry();
  let expired = false;
  let lastIssuedAtMs = null;
  entries.forEach((rawEntry, i) => {
    const entry = rawEntry && typeof rawEntry === 'object' && !Array.isArray(rawEntry)
      ? rawEntry : {};
    if (entry !== rawEntry) errors.push(`entry ${i}: not an object (malformed)`);
    if (entry.seq !== i) errors.push(`entry ${i}: seq ${entry.seq} (missing/reordered)`);
    if (entry.prevDigest !== prev)
      errors.push(`entry ${i}: prevDigest mismatch (missing/duplicate/reordered)`);
    const receipt = entry.receipt && typeof entry.receipt === 'object'
      && !Array.isArray(entry.receipt) ? entry.receipt : {};
    const wantChain = evidenceChainDigest(
      doc.network, i, prev, receipt.integrityDigest || '');
    if (entry.chainDigest !== wantChain)
      errors.push(`entry ${i}: chainDigest mismatch (tampered)`);
    prev = entry.chainDigest;
    if (!/^[0-9a-f]{64}$/.test(entry.prevDigest || '')
      || !/^[0-9a-f]{64}$/.test(entry.chainDigest || ''))
      errors.push(`entry ${i}: chain digests must be 64-char lowercase hex`);
    if (receipt.transactionHash != null
      && !/^[0-9a-f]{64}$/.test(receipt.transactionHash))
      errors.push(`entry ${i}: transactionHash is not a 64-char lowercase hex Stellar transaction hash`);
    for (const label of ['paymentId', 'sender', 'destination']) {
      const value = receipt[label];
      if (typeof value === 'string'
        && (value.length > 128 || /[\s\u0000-\u001f\u007f]/.test(value)))
        errors.push(`entry ${i}: ${label} is malformed`);
    }
    if (Number.isFinite(receipt.issuedAtMs)) {
      if (lastIssuedAtMs != null && receipt.issuedAtMs < lastIssuedAtMs)
        errors.push(`entry ${i}: issuedAtMs goes backwards (reordered receipts)`);
      lastIssuedAtMs = receipt.issuedAtMs;
      if (Number.isFinite(doc.exportedAtMs)
        && receipt.issuedAtMs > doc.exportedAtMs)
        errors.push(`entry ${i}: issued after the bundle export time (inconsistent timestamps)`);
      if (receipt.issuedAtMs > opts.nowMs + 60000)
        errors.push(`entry ${i}: issuedAtMs is in the future (inconsistent timestamps)`);
    }
    const v = verifyReceipt(receipt);
    if (!v.ok) errors.push(`entry ${i}: receipt invalid: ${v.detail}`);
    else {
      const reg = registry.register(receipt);
      if (!reg.ok) errors.push(`entry ${i}: ${reg.detail} (duplicate/replay)`);
    }
    if (receipt.issuedAtMs != null && receipt.evidenceFreshnessMs != null
      && opts.nowMs > receipt.issuedAtMs + receipt.evidenceFreshnessMs)
      expired = true;
    binding.push({ seq: i, paymentId: receipt.paymentId ?? null,
      sender: receipt.sender ?? null, destination: receipt.destination ?? null,
      asset: receipt.asset ?? null, amount: receipt.amount ?? null,
      memo: receipt.memo ?? '', idempotencyKey: receipt.idempotencyKey ?? null,
      status: receipt.status ?? null, receiptDigest: receipt.integrityDigest ?? null });
    const ref = ledgerRef(network, receipt.transactionHash,
      receipt.ledger, receipt.operationIndex);
    if (ref) ledgerEvidence.push(ref);
    if (receipt.status === 'VERIFIED' && !ref)
      errors.push(`entry ${i}: VERIFIED receipt without ledger evidence reference`);
  });
  const headHash = entries.length ? prev : evidenceGenesisDigest(doc.network);
  if (doc.headDigest && doc.headDigest !== headHash)
    errors.push('headDigest mismatch (truncated/extended/tampered)');
  if (opts.expectedHead && opts.expectedHead !== headHash)
    errors.push('head hash != externally anchored expected head');
  if (!opts.expectedHead)
    warnings.push('head not externally anchored: pass expectedHead from a separate channel to catch a fully rewritten bundle');
  if (opts.maxAgeMs != null && doc.exportedAtMs != null
    && opts.nowMs - doc.exportedAtMs > opts.maxAgeMs) expired = true;
  const checks = { chainLinkage: !errors.some(e => /prevDigest|chainDigest|seq/.test(e)),
    receiptsValid: !errors.some(e => /receipt invalid/.test(e)),
    noDuplicateOrReplay: !errors.some(e => /duplicate|replay|conflict/.test(e)),
    headMatches: !errors.some(e => /head/.test(e)),
    networkMatches: !errors.some(e => /network mismatch/.test(e)),
    complete: !errors.some(e => /receiptCount/.test(e)) };
  const status = errors.length ? 'INVALID' : expired ? 'EXPIRED'
    : !opts.expectedHead ? 'UNANCHORED' : 'VERIFIED';
  return result(status, { network, count: entries.length, headHash,
    declaredHeadHash: doc.headDigest ?? null, binding, ledgerEvidence,
    checks, errors, warnings,
    exportedAtMs: doc.exportedAtMs ?? null });
}

function verifyChainDoc(doc, opts) {
  const inner = doc.chain && !Array.isArray(doc.chain) ? doc.chain : doc;
  const chain = Array.isArray(inner.chain) ? inner.chain : inner;
  if (!Array.isArray(chain))
    return result('UNVERIFIED', { errors: ['no chain array found'] });
  if (!chain.length)
    return result('INCOMPLETE', { count: 0,
      errors: ['evidence contains no chain entries (missing evidence)'] });
  if (opts.expectedCount != null && chain.length < opts.expectedCount)
    return result('INCOMPLETE', { count: chain.length,
      errors: [`only ${chain.length} of expected ${opts.expectedCount} entries present (truncated)`] });
  const v = verifyChain(chain, { nowMs: opts.nowMs,
    expectedHead: opts.expectedHead ?? inner.head ?? doc.head ?? null,
    expectedLength: opts.expectedCount ?? inner.length ?? doc.length ?? null });
  const expiredOnly = v.errors.length > 0
    && v.errors.every(e => /expired/.test(e));
  const ledgerEvidence = chain
    .filter(e => e && typeof e === 'object' && e.payload?.hash)
    .map(e => ledgerRef(opts.network ?? 'testnet', e.payload.hash,
      e.payload.ledger ?? null, e.payload.operationIndex ?? null));
  const binding = chain.map(e => ({ index: e?.index ?? null,
    type: e?.type ?? null, hash: e?.hash ?? null,
    payloadHash: e?.payload?.hash ?? null,
    reservationId: e?.payload?.reservationId ?? null }));
  return result(v.ok && !opts.expectedHead ? 'UNANCHORED'
      : v.ok ? 'VERIFIED' : expiredOnly ? 'EXPIRED' : 'INVALID',
    { network: opts.network ?? null, count: chain.length, headHash: v.head,
      declaredHeadHash: inner.head ?? doc.head ?? null, binding,
      ledgerEvidence,
      checks: { chainLinkage: v.ok || expiredOnly,
        headMatches: !v.errors.some(e => /head/.test(e)),
        complete: !v.errors.some(e => /length/.test(e)) },
      errors: v.errors,
      warnings: opts.expectedHead ? []
        : ['head taken from the document itself; anchor it externally to catch a fully rewritten chain'] });
}

function verifySingleReceipt(receipt, opts) {
  if (!receipt || typeof receipt !== 'object')
    return result('UNVERIFIED', { errors: ['no receipt object'] });
  const missing = ['paymentId','sender','destination','asset','amount',
    'status','integrityDigest'].filter(k => receipt[k] == null);
  if (missing.length)
    return result('INCOMPLETE', { errors: [`receipt missing fields: ${missing.join(', ')}`] });
  const v = verifyReceipt(receipt, opts.expectedHead ?? null);
  const extraErrors = [];
  if (receipt.transactionHash != null
    && !/^[0-9a-f]{64}$/.test(receipt.transactionHash))
    extraErrors.push('transactionHash is not a 64-char lowercase hex Stellar transaction hash');
  if (Number.isFinite(receipt.issuedAtMs)
    && receipt.issuedAtMs > opts.nowMs + 60000)
    extraErrors.push('issuedAtMs is in the future (inconsistent timestamps)');
  const expired = receipt.issuedAtMs != null
    && receipt.evidenceFreshnessMs != null
    && opts.nowMs > receipt.issuedAtMs + receipt.evidenceFreshnessMs;
  const network = opts.network ?? null;
  const ok = v.ok && !extraErrors.length;
  return result(!ok ? 'INVALID' : expired ? 'EXPIRED'
    : !opts.expectedHead ? 'UNANCHORED' : 'VERIFIED', {
    network, count: 1, headHash: receipt.integrityDigest,
    binding: [{ paymentId: receipt.paymentId, sender: receipt.sender,
      destination: receipt.destination, asset: receipt.asset,
      amount: receipt.amount, memo: receipt.memo ?? '',
      idempotencyKey: receipt.idempotencyKey ?? null,
      status: receipt.status, receiptDigest: receipt.integrityDigest }],
    ledgerEvidence: [ledgerRef(network, receipt.transactionHash,
      receipt.ledger, receipt.operationIndex)].filter(Boolean),
    checks: { receiptValid: ok },
    errors: [...(v.ok ? [] : [v.detail]), ...extraErrors],
    warnings: ['single receipt: no chain/head anchor — integrity only, not payment proof'] });
}

// input: parsed object or JSON/JSONL text.
export function verifyEvidence(input, {
  nowMs = Date.now(), expectedHead = null, expectedCount = null,
  expectedNetwork = null, network = null, maxAgeMs = null } = {}) {
  // NaN clock/TTL previously made every expiry comparison false and
  // stale evidence verified. Malformed time inputs fail closed.
  if (!Number.isFinite(nowMs))
    return result('INVALID', { errors: ['malformed clock: finite nowMs required'] });
  if (maxAgeMs != null && (!Number.isFinite(maxAgeMs) || maxAgeMs < 0))
    return result('INVALID', { errors: ['malformed maxAgeMs: finite non-negative TTL required'] });
  if (expectedCount != null
      && (!Number.isSafeInteger(expectedCount) || expectedCount < 0))
    return result('INVALID', { errors: ['malformed expectedCount'] });
  const opts = { nowMs, expectedHead, expectedCount, expectedNetwork,
    network, maxAgeMs };
  let doc = input;
  if (typeof input === 'string') {
    const text = input.trim();
    try { doc = JSON.parse(text); } catch {
      // JSONL: header line + one entry per line.
      const lines = text.split('\n').filter(l => l.trim());
      try {
        const header = JSON.parse(lines[0]);
        if (header.format === 'stellar-aegis/evidence-jsonl/v1') {
          doc = { ...header, format: 'stellar-aegis/evidence-bundle/v1',
            receipts: lines.slice(1).map(l => JSON.parse(l)) };
        } else return result('UNVERIFIED', { errors: ['unrecognized JSONL header'] });
      } catch { return result('UNVERIFIED', { errors: ['invalid JSON/JSONL'] }); }
    }
  }
  if (!doc || typeof doc !== 'object')
    return result('UNVERIFIED', { errors: ['evidence is not an object'] });
  if (doc.format === 'stellar-aegis/evidence-bundle/v1')
    return verifyBundle(doc, opts);
  if (doc.chain || Array.isArray(doc)) {
    // Testnet-evidence document: verify its chain and surface the
    // scenario ledger references + reservation binding.
    const base = verifyChainDoc(doc, opts);
    if (Array.isArray(doc.scenarios)) {
      base.network = doc.network ?? base.network;
      base.ledgerEvidence = doc.scenarios.flatMap(rawS => {
        const s = rawS && typeof rawS === 'object' ? rawS : {};
        const refs = [];
        if (s.hash) refs.push(ledgerRef(doc.network, s.hash,
          s.ledger ?? s.binding?.ledger ?? null,
          s.binding?.operationIndex ?? null));
        if (s.trustlineHash) refs.push(ledgerRef(doc.network, s.trustlineHash, null, null));
        return refs;
      });
      base.binding = doc.scenarios.map(rawS => {
        const s = rawS && typeof rawS === 'object' ? rawS : {};
        return { name: s.name, kind: s.kind,
        reservationId: s.binding?.reservationId ?? null,
        hash: s.hash ?? null, ledger: s.ledger ?? s.binding?.ledger ?? null,
        operationIndex: s.binding?.operationIndex ?? null,
        evidenceDigest: s.binding?.evidenceDigest ?? null };
      });
      const provenWithoutBinding = doc.scenarios.filter(s =>
        s && typeof s === 'object' && s.settlementProven
        && !s.binding?.reservationId);
      if (provenWithoutBinding.length)
        base.warnings.push(`${provenWithoutBinding.length} proven settlement(s) without reservationId binding (legacy evidence; new settlements must bind)`);
    }
    return base;
  }
  if (doc.receipt) return verifySingleReceipt(doc.receipt, opts);
  if (doc.paymentId || doc.integrityDigest) return verifySingleReceipt(doc, opts);
  return result('UNVERIFIED',
    { errors: ['unrecognized evidence format (expected evidence bundle, chain export, or receipt)'] });
}
export { GENESIS_HASH };
