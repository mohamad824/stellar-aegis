// Input validation — network passphrase / issuer / destination / asset.
// Fail-closed and pure (no network): a value that cannot be proven
// well-formed is rejected with a reason, never coerced to a default.
// In particular a custom/unknown network passphrase is never silently
// treated as PUBLIC, and a secret seed (S...) is never accepted where
// a public address belongs. Aegis holds no keys.
import * as S from '@stellar/stellar-sdk';

export const KNOWN_NETWORK_PASSPHRASES = Object.freeze({
  public: S.Networks.PUBLIC,
  testnet: S.Networks.TESTNET,
  futurenet: S.Networks.FUTURENET,
});

const isStr = v => typeof v === 'string' && v.length > 0;
const fail = (errors, extra = {}) => ({ ok: false, errors, ...extra });
const pass = (extra = {}) => ({ ok: true, errors: [], ...extra });

export function addressKind(address) {
  if (!isStr(address)) return null;
  const a = address.trim();
  if (S.StrKey.isValidEd25519PublicKey(a)) return 'account'; // G...
  if (S.StrKey.isValidMed25519PublicKey(a)) return 'muxed'; // M...
  if (S.StrKey.isValidContract(a)) return 'contract'; // C...
  if (S.StrKey.isValidEd25519SecretSeed(a)) return 'secret'; // S... — never an address
  return null;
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
