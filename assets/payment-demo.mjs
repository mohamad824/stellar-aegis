// Pure demo logic for the Praesidium dashboard (dashboard.html).
// Everything here is SIMULATION data and local classification only:
// no keys, no signing, no submission, no network. The real product
// logic lives in src/ (Rust kernel + JS); this module only drives
// the labelled demo surface and is unit-tested in test/ux-ui.test.mjs.

export const STATUS_META = {
  ready:    { label: 'Ready',           tone: 'ok',      explain: 'Checked and safe to proceed. You still approve and send it yourself.' },
  attention:{ label: 'Needs attention', tone: 'warn',    explain: 'Something needs a human look before this payment proceeds.' },
  blocked:  { label: 'Blocked',         tone: 'bad',     explain: 'Stopped before signing. Sending it as-is would fail or pay twice.' },
  unknown:  { label: 'Unknown outcome', tone: 'unknown', explain: 'We do not know yet whether it arrived. Never resend — investigate first.' },
  verified: { label: 'Verified settled',tone: 'ok',      explain: 'Ledger evidence confirms this exact payment settled.' },
  unverified:{label: 'Unverified',      tone: 'warn',    explain: 'Not enough evidence to be sure. Unverified never means paid.' },
};

// Labelled demo dataset — SIMULATION, not production metrics.
export const DEMO_PAYMENTS = [
  { ref: 'seller-1042-june', recipient: 'GDEMOSELLERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', amount: '250.00', asset: 'USDC', status: 'verified',  ts: '2026-06-30 09:14', evidence: 'sim-tx-8f31' },
  { ref: 'seller-1043-june', recipient: 'GDEMOSELLERBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', amount: '180.50', asset: 'USDC', status: 'ready',     ts: '2026-06-30 09:15', evidence: null },
  { ref: 'seller-1044-june', recipient: 'GDEMOSELLERCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', amount: '320.00', asset: 'USDC', status: 'blocked',   ts: '2026-06-30 09:15', evidence: null },
  { ref: 'seller-1045-june', recipient: 'GDEMOSELLERDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD', amount: '95.25',  asset: 'USDC', status: 'unknown',   ts: '2026-06-30 09:16', evidence: 'sim-tx-91aa' },
  { ref: 'seller-1046-june', recipient: 'GDEMOSELLEREEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE', amount: '410.00', asset: 'USDC', status: 'attention', ts: '2026-06-30 09:17', evidence: null },
  { ref: 'seller-1047-june', recipient: 'GDEMOSELLERFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF', amount: '60.00',  asset: 'XLM',  status: 'verified',  ts: '2026-06-30 09:18', evidence: 'sim-tx-77c2' },
];

export function summarize(payments) {
  const s = { total: payments.length, ready: 0, attention: 0, blocked: 0, unknown: 0, verified: 0, unverified: 0 };
  for (const p of payments) if (p.status in s) s[p.status] += 1;
  return s;
}

const ADDRESS_RE = /^G[A-Z2-7]{55}$/;
export function validatePaymentInput({ recipient = '', asset = '', amount = '', reference = '', memo = '' } = {}) {
  const errors = {};
  if (!ADDRESS_RE.test(recipient.trim()))
    errors.recipient = 'Enter a Stellar address: 56 characters starting with G. Copy it from the receiver\u2019s wallet — never type it by hand.';
  if (!['USDC', 'XLM'].includes(asset))
    errors.asset = 'Choose USDC or XLM for this demo.';
  const n = Number(amount);
  if (!amount || !Number.isFinite(n) || n <= 0)
    errors.amount = 'Enter an amount greater than zero.';
  else if (!/^\d+(\.\d{1,7})?$/.test(String(amount).trim()))
    errors.amount = 'Use at most 7 decimal places (Stellar precision).';
  if (!reference.trim())
    errors.reference = 'Give this payment a unique reference — it is what stops the same payment going twice.';
  else if (reference.trim().length > 64)
    errors.reference = 'Keep the reference to 64 characters or fewer.';
  if (memo && new TextEncoder().encode(memo).length > 28)
    errors.memo = 'Memo is too long: Stellar text memos hold at most 28 bytes.';
  return { ok: Object.keys(errors).length === 0, errors };
}

// Local simulation of the safety check. Duplicate reference = blocked
// before signing; large amount = needs attention; otherwise ready.
export function classifyDemoPayment(input, existingRefs = []) {
  const v = validatePaymentInput(input);
  if (!v.ok) return { status: 'blocked', reason: 'Fix the highlighted fields first.', errors: v.errors };
  if (existingRefs.includes(input.reference.trim()))
    return { status: 'blocked', reason: `Reference “${input.reference.trim()}” was already used. The same payment can never be sent twice — this duplicate was stopped before signing.` };
  if (Number(input.amount) >= 1000)
    return { status: 'attention', reason: 'Large amount for this demo policy. A second person should approve it before it proceeds.' };
  return { status: 'ready', reason: 'Recipient format, asset, amount and reference check out. Ready for your own wallet to approve — Praesidium never signs or submits.' };
}

export function filterPayments(payments, { query = '', status = 'all', sort = 'newest' } = {}) {
  const q = query.trim().toLowerCase();
  let out = payments.filter((p) =>
    (status === 'all' || p.status === status) &&
    (!q || p.ref.toLowerCase().includes(q) || p.recipient.toLowerCase().includes(q)));
  if (sort === 'amount-desc') out = [...out].sort((a, b) => Number(b.amount) - Number(a.amount));
  else if (sort === 'amount-asc') out = [...out].sort((a, b) => Number(a.amount) - Number(b.amount));
  else out = [...out].sort((a, b) => b.ts.localeCompare(a.ts));
  return out;
}
