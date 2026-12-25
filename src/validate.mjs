// Input validation — network passphrase / issuer / destination / asset.
// Fail-closed and pure (no network, no platform imports — identical in
// Node and the browser so the dashboard runs production validation):
// a value that cannot be proven well-formed is rejected with a reason,
// never coerced to a default. In particular a custom/unknown network
// passphrase is never silently treated as PUBLIC, and a secret seed
// (S...) is never accepted where a public address belongs. Aegis
// holds no keys. StrKey decoding (RFC4648 base32 + CRC16-XModem
// checksum) is implemented here and parity-tested against the
// official Stellar SDK; the SDK remains the XDR transport.

export const KNOWN_NETWORK_PASSPHRASES = Object.freeze({
  public: 'Public Global Stellar Network ; September 2015',
  testnet: 'Test SDF Network ; September 2015',
  futurenet: 'Test SDF Future Network ; October 2022',
});

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Decode(str) {
  let bits = 0, value = 0; const out = [];
  for (const ch of str) {
    const idx = B32.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  if (bits >= 5 || (value & ((1 << bits) - 1)) !== 0) return null;
  return Uint8Array.from(out);
}
function crc16Xmodem(bytes) {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++)
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}
// version byte -> [kind, payloadBytes]
const STRKEY_KINDS = { 48: ['account', 32], 96: ['muxed', 40],
  16: ['contract', 32], 144: ['secret', 32] };
export function strKeyKind(address) {
  if (typeof address !== 'string' || !/^[A-Z2-7]+$/.test(address)) return null;
  const raw = base32Decode(address);
  if (!raw || raw.length < 3) return null;
  const spec = STRKEY_KINDS[raw[0]];
  if (!spec || raw.length !== 1 + spec[1] + 2) return null;
  const body = raw.subarray(0, raw.length - 2);
  const want = crc16Xmodem(body);
  const got = raw[raw.length - 2] | (raw[raw.length - 1] << 8);
  return want === got ? spec[0] : null;
}

const isStr = v => typeof v === 'string' && v.length > 0;
const fail = (errors, extra = {}) => ({ ok: false, errors, ...extra });
const pass = (extra = {}) => ({ ok: true, errors: [], ...extra });

export function addressKind(address) {
  if (!isStr(address)) return null;
  return strKeyKind(address.trim());
}

// Destination for a classic payment: G... account, or M... muxed when
// explicitly allowed. Contract (C...) destinations are rejected for
// classic payments (they need a Soroban invocation, not a payment op).
export function validateDestination(destination, { allowMuxed = true, allowContract = false } = {}) {
  if (!isStr(destination)) return fail(['destination is required and must be a string']);
  const a = destination.trim();
  if (a !== destination) return fail(['destination must not contain surrounding whitespace']);
  const kind = addressKind(a);
  if (kind === 'secret') return fail(['destination is a secret seed (S...) — keys never enter Aegis; use the G... public address']);
  if (kind === 'account') return pass({ kind, destination: a });
  if (kind === 'muxed') {
    return allowMuxed ? pass({ kind, destination: a })
      : fail(['muxed (M...) destination not allowed here; use the base G... account plus memo']);
  }
  if (kind === 'contract') {
    return allowContract ? pass({ kind, destination: a })
      : fail(['contract (C...) destination cannot receive a classic payment; use a Soroban invocation descriptor']);
  }
  return fail([`destination "${a.slice(0, 12)}…" is not a valid Stellar address (StrKey checksum failed)`]);
}

// Issuer of an issued asset: must be a plain G... account. Muxed,
// contract and secret values are all rejected.
export function validateIssuer(issuer) {
  if (!isStr(issuer)) return fail(['asset issuer is required for a non-native asset']);
  const a = issuer.trim();
  const kind = addressKind(a);
  if (kind === 'secret') return fail(['asset issuer is a secret seed (S...) — keys never enter Aegis']);
  if (kind === 'account') return pass({ kind, issuer: a });
  if (kind) return fail([`asset issuer must be a G... account address, got a ${kind} address`]);
  return fail([`asset issuer "${a.slice(0, 12)}…" is not a valid Stellar account address (StrKey checksum failed)`]);
}

const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;
// Asset label "XLM" (native) or "CODE:ISSUER". Native must not carry an
// issuer; an issued asset must carry a valid one. Codes are
// case-sensitive: "usdc" is a different asset from "USDC".
export function validateAssetLabel(label) {
  if (!isStr(label)) return fail(['asset label is required ("XLM" or "CODE:ISSUER")']);
  const [code, issuer, ...rest] = label.split(':');
  if (rest.length) return fail([`asset label "${label}" has too many ":" separators`]);
  if (!ASSET_CODE_RE.test(code || '')) return fail([`asset code "${code}" must be 1-12 alphanumeric characters`]);
  if (code === 'XLM' && !issuer) return pass({ native: true, code, issuer: null, label: 'XLM' });
  if (!issuer) return fail([`issued asset ${code} requires an issuer: use "${code}:G…"`]);
  const v = validateIssuer(issuer);
  if (!v.ok) return fail(v.errors);
  return pass({ native: false, code, issuer: v.issuer, label: `${code}:${v.issuer}` });
}

export function validateAsset(code, issuer) {
  if (!isStr(code)) return fail(['asset code is required']);
  if (code === 'XLM' && !issuer) return pass({ native: true, code, issuer: null, label: 'XLM' });
  return validateAssetLabel(issuer ? `${code}:${issuer}` : code);
}

// Network passphrase: known passphrases are named; a custom passphrase
// is accepted only when the caller explicitly allows it AND (when an
// expected passphrase/network is given) it matches exactly. Empty or
// mismatched passphrases fail closed — XDR built for the wrong network
// is a classic wrong-network signing accident.
export function validateNetworkPassphrase(passphrase, { expected = null, allowCustom = false } = {}) {
  if (!isStr(passphrase)) {
    return fail(['network passphrase is required; refusing to default to PUBLIC']);
  }
  const known = Object.entries(KNOWN_NETWORK_PASSPHRASES)
    .find(([, v]) => v === passphrase)?.[0] ?? null;
  let expectedPassphrase = null;
  if (expected) {
    expectedPassphrase = KNOWN_NETWORK_PASSPHRASES[expected] ?? expected;
    if (passphrase !== expectedPassphrase) {
      return fail([`network passphrase mismatch: expected ${expected} ("${expectedPassphrase}"), got "${passphrase}" — refusing to build/sign for the wrong network`],
        { network: known });
    }
  }
  if (!known && !allowCustom && !expected) {
    return fail([`unknown network passphrase "${passphrase}"; pass allowCustom:true (or an expected passphrase) to use a custom network explicitly`],
      { network: null });
  }
  return pass({ network: known ?? 'custom', passphrase });
}

// Combined preflight-input shape check used by REST/demo before any
// ledger read: destination + asset + amount + passphrase together.
export function validatePaymentInput(input = {}, { expectedNetwork = null, allowCustomPassphrase = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return fail(['payment input must be an object']);
  const errors = [];
  const dest = validateDestination(input.destination);
  if (!dest.ok) errors.push(...dest.errors);
  const asset = input.asset
    ? validateAssetLabel(input.asset)
    : validateAsset(input.assetCode || 'XLM', input.assetIssuer || '');
  if (!asset.ok) errors.push(...asset.errors);
  const amount = String(input.amount ?? '');
  if (!/^\d+(\.\d{1,7})?$/.test(amount) || Number(amount) <= 0) {
    errors.push('amount must be a positive Stellar amount with at most 7 decimal places');
  }
  if (input.source != null && input.source !== '') {
    const src = validateDestination(input.source, { allowMuxed: true });
    if (!src.ok) errors.push(...src.errors.map(e => `source: ${e}`));
  }
  let network = null;
  if (input.networkPassphrase != null) {
    const v = validateNetworkPassphrase(input.networkPassphrase,
      { expected: expectedNetwork, allowCustom: allowCustomPassphrase });
    if (!v.ok) errors.push(...v.errors); else network = v.network;
  } else if (expectedNetwork) {
    network = KNOWN_NETWORK_PASSPHRASES[expectedNetwork] ? expectedNetwork : 'custom';
  }
  return errors.length
    ? fail(errors)
    : pass({ destination: dest.destination, destinationKind: dest.kind,
        asset: asset.label, amount, network });
}
