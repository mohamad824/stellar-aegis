// Demo logic for the Praesidium dashboard (dashboard.html).
// The payment dataset and classification here are SIMULATION only:
// no keys, no signing, no submission. Address validation, however,
// is the production StrKey check (RFC4648 base32 + CRC16-XModem
// checksum) imported from src/validate.mjs — the same code the
// product runs — so a mistyped address is caught for real.
// The one network function, investigateHorizonTransaction, is a
// read-only lookup against Stellar Horizon and is labelled
// REAL TESTNET wherever its result is shown; it never upgrades
// missing or conflicting evidence to "verified".
import { strKeyKind } from '../src/validate.mjs';

export const STATUS_META = {
  ready:    { label: 'Ready',           tone: 'ok',      explain: 'Checked and safe to proceed. You still approve and send it yourself.' },
  attention:{ label: 'Needs attention', tone: 'warn',    explain: 'Something needs a human look before this payment proceeds.' },
  blocked:  { label: 'Blocked',         tone: 'bad',     explain: 'Stopped before signing. Sending it as-is would fail or pay twice.' },
  unknown:  { label: 'Unknown outcome', tone: 'unknown', explain: 'We do not know yet whether it arrived. Never resend — investigate first.' },
  verified: { label: 'Verified settled',tone: 'ok',      explain: 'Ledger evidence confirms this exact payment settled.' },
  unverified:{label: 'Unverified',      tone: 'warn',    explain: 'Not enough evidence to be sure. Unverified never means paid.' },
};

// A real, checksum-valid Stellar address used only as demo input
// (deterministic test vector, not anyone's funded account).
export const DEMO_RECIPIENT = 'GAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQDZ7H';

// Labelled demo dataset — SIMULATION, not production metrics and
// not real transactions. Recipients are checksum-valid test
// vectors so the demo never teaches a fake address format.
export const DEMO_PAYMENTS = [
  { ref: 'seller-1042-june', recipient: 'GAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQDZ7H', amount: '250.00', asset: 'USDC', status: 'verified',  ts: '2026-06-30 09:14', evidence: 'sim-tx-8f31' },
  { ref: 'seller-1043-june', recipient: 'GABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEJXA', amount: '180.50', asset: 'USDC', status: 'ready',     ts: '2026-06-30 09:15', evidence: null },
  { ref: 'seller-1044-june', recipient: 'GABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQHGPC', amount: '320.00', asset: 'USDC', status: 'blocked',   ts: '2026-06-30 09:15', evidence: null },
  { ref: 'seller-1045-june', recipient: 'GACAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAJJHP', amount: '95.25',  asset: 'USDC', status: 'unknown',   ts: '2026-06-30 09:16', evidence: 'sim-tx-91aa' },
  { ref: 'seller-1046-june', recipient: 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N', amount: '410.00', asset: 'USDC', status: 'attention', ts: '2026-06-30 09:17', evidence: null },
  { ref: 'seller-1047-june', recipient: 'GADAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDANWXK', amount: '60.00',  asset: 'XLM',  status: 'verified',  ts: '2026-06-30 09:18', evidence: 'sim-tx-77c2' },
];

export function summarize(payments) {
  const s = { total: payments.length, ready: 0, attention: 0, blocked: 0, unknown: 0, verified: 0, unverified: 0 };
  for (const p of payments) if (p.status in s) s[p.status] += 1;
  return s;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// True only for a checksum-valid classic account (G…) or muxed
// account (M…) StrKey. Secret seeds (S…), contract ids (C…),
// lowercase, wrong length and single-character typos all fail.
export function isValidStellarAddress(address) {
  if (typeof address !== 'string' || address !== address.trim()) return false;
  const kind = strKeyKind(address);
  return kind === 'account' || kind === 'muxed';
}

const MAX_STROOPS = 9223372036854775807n;
export function validatePaymentInput({ recipient = '', asset = '', amount = '', reference = '', memo = '' } = {}) {
  const errors = {};
  const addr = String(recipient);
  if (addr !== addr.trim() || !addr)
    errors.recipient = 'Paste the recipient address exactly as copied — no spaces around it.';
  else if (strKeyKind(addr) === 'secret')
    errors.recipient = 'That looks like a SECRET key (starts with S). Never paste a secret key anywhere. Use the public address — G… (56 characters) or muxed M… (69 characters).';
  else if (strKeyKind(addr) === 'contract')
    errors.recipient = 'That is a contract address (starts with C), not a payment account. Use the receiver\u2019s public address — G… (56 characters) or muxed M… (69 characters).';
  else if (!isValidStellarAddress(addr))
    errors.recipient = 'This address failed its built-in checksum — at least one character is wrong. Copy it again from the receiver\u2019s wallet; never type it by hand.';
  if (!['USDC', 'XLM'].includes(asset))
    errors.asset = 'Choose USDC or XLM for this demo.';
  const amt = String(amount).trim();
  if (!/^\d+(\.\d{1,7})?$/.test(amt))
    errors.amount = 'Enter a plain amount like 250.00 — digits only, at most 7 decimal places, no commas or exponents.';
  else {
    const [whole, frac = ''] = amt.split('.');
    const stroops = BigInt(whole) * 10000000n + BigInt((frac + '0000000').slice(0, 7));
    if (stroops <= 0n) errors.amount = 'Enter an amount greater than zero.';
    else if (stroops > MAX_STROOPS) errors.amount = 'That amount is larger than Stellar can represent.';
  }
  const ref = String(reference);
  if (!ref.trim())
    errors.reference = 'Give this payment a unique reference — it is what stops the same payment going twice.';
  else if (ref.trim().length > 64)
    errors.reference = 'Keep the reference to 64 characters or fewer.';
  else if (/[\u0000-\u001f\u007f]/.test(ref))
    errors.reference = 'The reference contains invisible control characters. Retype it as plain text.';
  if (memo && new TextEncoder().encode(String(memo)).length > 28)
    errors.memo = 'Memo is too long: Stellar text memos hold at most 28 bytes.';
  else if (memo && /[\u0000-\u001f\u007f]/.test(String(memo)))
    errors.memo = 'The memo contains invisible control characters. Retype it as plain text.';
  return { ok: Object.keys(errors).length === 0, errors };
}

// Local simulation of the safety check. Duplicate reference = blocked
// before signing; large amount = needs attention; otherwise ready.
// The address checksum above is real; everything else is labelled
// simulation and moves no money.
export function classifyDemoPayment(input, existingRefs = []) {
  const v = validatePaymentInput(input);
  if (!v.ok) return { status: 'blocked', reason: 'Fix the highlighted fields first.', errors: v.errors };
  if (existingRefs.includes(input.reference.trim()))
    return { status: 'blocked', reason: `Reference “${input.reference.trim()}” was already used in this demo dataset. The same payment can never be sent twice — this duplicate was stopped before signing.` };
  if (Number(input.amount) >= 1000)
    return { status: 'attention', reason: 'Large amount for this demo policy. A second person should approve it before it proceeds.' };
  return { status: 'ready', reason: 'Address checksum, asset, amount and reference check out (simulation). Ready for your own wallet to approve — Praesidium never signs or submits.' };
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

// --- Real Horizon investigation (read-only) ---------------------
// Distinct from the demo UNKNOWN above: this queries a real
// Stellar Horizon for one transaction hash. Outcomes:
//   settled      — Horizon reports successful=true for this hash
//   failed       — Horizon reports successful=false
//   inconclusive — not found, unreachable, malformed, or evidence
//                  that does not match the hash asked about.
// Inconclusive is never upgraded to settled, and nothing here
// resends or retries a payment.
export const HORIZON_TESTNET_SOURCES = Object.freeze([
  'https://horizon-testnet.stellar.org',
  'https://stellar-testnet.gateway.tatum.io',
]);

export async function investigateHorizonTransaction(hash, {
  fetchFn = globalThis.fetch,
  baseUrl = null,
  sources = null,
  cache = null,
  nowMs = Date.now(),
  timeoutMs = 8000,
} = {}) {
  const env = 'REAL TESTNET';
  const h = String(hash ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(h))
    return { state: 'inconclusive', env, reason: 'That is not a transaction hash (64 hex characters). Nothing was looked up, and nothing should be resent.' };
  const list = sources ?? (baseUrl ? [baseUrl] : HORIZON_TESTNET_SOURCES);
  let saw404 = false;
  for (const [i, base] of list.entries()) {
    let res;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        res = await fetchFn(`${base}/transactions/${h}`, { signal: ctrl.signal });
      } finally { clearTimeout(t); }
    } catch { continue; } // source down: try the next operator
    if (res.status === 404) { saw404 = true; continue; }
    if (!res.ok) continue;
    let body;
    try { body = await res.json(); } catch { continue; }
    if (!body || body.hash !== h || typeof body.successful !== 'boolean' || !Number.isInteger(body.ledger))
      continue; // mismatched evidence from this source proves nothing
    const via = i > 0 ? ` (via fallback source ${base}; the primary Horizon was unavailable)` : '';
    const result = body.successful === false
      ? { state: 'failed', env, hash: h, ledger: body.ledger, source: base, reason: `Horizon reports this transaction FAILED in ledger ${body.ledger}${via}. A failed transaction moved no money; a corrected payment needs a new reference and a fresh safety check.` }
      : { state: 'settled', env, hash: h, ledger: body.ledger, source: base, reason: `Horizon reports this transaction succeeded in ledger ${body.ledger} on Stellar Testnet${via}. This proves the transaction settled; matching it to a specific payout still requires checking its operations against the payment intent.` };
    cache?.set(h, { result, fetchedAtMs: nowMs });
    return result;
  }
  const cached = cache?.get(h);
  if (cached && !saw404)
    return { state: 'inconclusive', env, hash: h, stale: true,
      label: 'UNVERIFIED_STALE_CACHE',
      reason: `Every Horizon source is unreachable. Earlier evidence (ledger ${cached.result.ledger}, fetched ${Math.max(0, nowMs - cached.fetchedAtMs)}ms ago) is shown as UNVERIFIED_STALE_CACHE for context only — it is not a fresh verification. Do not resend.` };
  return { state: 'inconclusive', env, hash: h, reason: saw404
    ? 'No Horizon source has a record of this hash. It may not have been submitted, or may not be visible yet — either way the outcome is unproven. Do not resend on this evidence alone.'
    : 'Every Horizon source could not be reached, so the outcome is still unknown. Do not resend — check again when the network is back.' };
}

// --- Guided demo scenario (SIMULATION end to end) ---------------
// One marketplace payout from first check to settlement evidence,
// computed from the demo logic above so every step is an actual
// result, not a hard-coded PASS. Every step is simulation: no
// money moves and the "ledger evidence" is pretend, labelled so.
export function runDemoScenario() {
  const refs = DEMO_PAYMENTS.map((p) => p.ref);
  const input = { recipient: DEMO_RECIPIENT, asset: 'USDC', amount: '250.00', reference: 'seller-1048-june', memo: '' };
  const first = classifyDemoPayment(input, refs);
  const duplicate = classifyDemoPayment(input, [...refs, input.reference]);
  const typo = classifyDemoPayment({ ...input, recipient: DEMO_RECIPIENT.slice(0, -1) + 'A', reference: 'seller-1049-june' }, refs);
  return [
    { step: '1. Validate', env: 'SIMULATION', status: first.status,
      text: `Payout ${input.reference} for ${input.amount} ${input.asset}: address checksum verified for real, demo policy says ${STATUS_META[first.status].label}.` },
    { step: '2. Protect', env: 'SIMULATION', status: duplicate.status,
      text: `The same reference submitted again is ${STATUS_META[duplicate.status].label} before signing — the seller cannot be paid twice.` },
    { step: '3. Typo guard', env: 'SIMULATION', status: typo.status,
      text: 'One changed character in the address fails the StrKey checksum and is blocked before anything is signed.' },
    { step: '4. Recover', env: 'SIMULATION', status: 'unknown',
      text: 'Pretend the result never came back: outcome UNKNOWN. The demo investigation below shows the safe path; a real investigation queries Horizon by transaction hash. Never blindly resend.' },
    { step: '5. Verify', env: 'SIMULATION', status: 'verified',
      text: 'In this simulated scenario the pretend ledger evidence shows the payout arrived exactly once, so the correct action is to do nothing. Real settlement proof is the Horizon investigation and the evidence verifier — not this demo.' },
  ];
}

// --- Real backend connection safety -------------------------------
// The dashboard sends an API key, so the backend address is
// validated BEFORE anything is sent: HTTPS anywhere, plain HTTP
// only to loopback (localhost, 127.0.0.0/8, ::1). Remote HTTP,
// other schemes, and URLs with embedded credentials are refused
// and the key is never transmitted.
export function validateBackendUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? '').trim()); }
  catch { return { ok: false, reason: 'Enter a backend address like https://ops.example.com or http://127.0.0.1:8787.' }; }
  if (u.username || u.password)
    return { ok: false, reason: 'Remove the username/password from the address — the API key goes in the key field, never in the URL.' };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const loopback = host === 'localhost' || host === '::1'
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  if (u.protocol === 'https:') return { ok: true, url: u.origin + u.pathname.replace(/\/+$/, '') };
  if (u.protocol === 'http:' && loopback) return { ok: true, url: u.origin + u.pathname.replace(/\/+$/, '') };
  if (u.protocol === 'http:')
    return { ok: false, reason: 'Refused: plain HTTP to a remote host would expose your API key. Use HTTPS, or HTTP only to localhost/127.0.0.1.' };
  return { ok: false, reason: 'Refused: only HTTPS (any host) or HTTP to localhost/loopback is allowed for the API key.' };
}

// Render an UNTRUSTED backend /v1/payments response. Every value is
// type-checked and HTML-escaped before it reaches innerHTML: count
// must be a non-negative safe integer (a string count — the classic
// XSS smuggle — is rejected outright), payments must be an array of
// plain objects, and every rendered field passes escapeHtml.
export function renderBackendPaymentsHtml(data) {
  if (!data || typeof data !== 'object' || data.ok !== true
      || !Number.isSafeInteger(data.count) || data.count < 0
      || !Array.isArray(data.payments)
      || data.payments.some((p) => !p || typeof p !== 'object' || Array.isArray(p)))
    return null;
  const head = `<p><span class="status ok">Connected</span> <span class="env testnet">REAL BACKEND</span> `
    + `${escapeHtml(data.count)} real reservation(s) from your backend. `
    + 'These replace nothing above — demo stays labelled simulation.</p>';
  if (!data.payments.length) return head + '<p>No reservations yet on this backend.</p>';
  const cell = (v) => escapeHtml(v ?? '');
  const rows = data.payments.map((p) => `<tr><td class="mono">${cell(p.reference ?? p.reservationId)}</td>`
    + `<td class="mono">${cell(String(p.destination ?? '').slice(0, 10))}…</td>`
    + `<td class="num">${cell(p.amount)} ${cell(p.asset)}</td>`
    + `<td>${cell(p.status)}</td><td>${cell(p.reservedAt)}</td>`
    + `<td>${typeof p.hash === 'string' && p.hash ? `<span class="mono">${cell(p.hash.slice(0, 12))}…</span>` : '—'}</td></tr>`).join('');
  return head + '<div class="tablewrap"><table><thead><tr><th>Reference</th><th>Recipient</th>'
    + '<th class="num">Amount</th><th>Status</th><th>Reserved</th><th>Evidence</th></tr></thead>'
    + `<tbody>${rows}</tbody></table></div>`;
}
