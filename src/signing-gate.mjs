// Signing security — XDR binding + one-time signing authorization.
//
// Why this module exists (Task C audit, 24 Dec 2026): the final gate
// previously trusted plan *metadata* (payments[], sequenceUsed, signer)
// and never parsed the XDR bytes. An attacker or buggy caller could
// validate one payment and hand the signer a different envelope
// (swapped destination/amount, extra operation, wrong source or
// sequence, inflated fee, already-signed envelope) and the gate still
// said READY. Metadata is a claim; the envelope is what gets signed.
// This module binds the two, byte for byte, before any READY verdict:
//
//   network   plan passphrase must equal the caller-pinned expected
//             passphrase (default PUBLIC — a testnet plan never passes
//             a mainnet gate by accident, and vice versa);
//   account   envelope source must equal the step signer, and every
//             payout sender must equal that signer;
//   sequence  envelope sequence must equal sequenceUsed + 1 (Stellar
//             SDK semantics: Account holds the current sequence, the
//             transaction consumes current + 1) — freshness against
//             the live account is checked separately by the gate;
//   operations every operation in the envelope must be accounted for
//             by the step metadata (payment / claimable / changeTrust
//             only — any other operation type is smuggled value or
//             authority and is rejected), matching destination, asset,
//             exact stroop amount, claimant and memo;
//   fee       total fee must be within [100, maxFeePerOpStroops] per
//             operation (default cap 100 = exactly what buildUnsigned
//             emits; raising the cap is an explicit operator decision);
//   timebounds maxTime must exist and not be expired, minTime must
//             not be in the future;
//   unsigned  an envelope that already carries signatures, or a
//             fee-bump envelope, is never a fresh signing handoff.
//
// A passed gate issues a one-time signing authorization: an object
// registered by identity in this process (a forged `{ok:true}` plain
// object, or a JSON copy of a real verdict, is not registered and is
// refused by the wallet adapter). Consuming an authorization burns
// that exact envelope (network + XDR hash) for the life of the
// process: duplicate signing of the same envelope is refused even if
// the gate is re-run and a fresh authorization is issued. If the
// wallet call fails after consumption the envelope stays burned —
// fail closed; rebuild with a fresh sequence/reservation instead of
// re-signing the same bytes.
//
// Fase 4 (durable multi-process authorization): every authorization
// now carries a single-use nonce, an issue/expiry window (default
// 15 minutes, hard cap 24 hours — a gate verdict is fresh evidence,
// not a standing permission), and a per-step transaction fingerprint
// binding network + signer + sequences + tx hash + XDR hash + fee.
// With an authorizer key (Ed25519, held outside the repo, verified
// against a pinned public key exactly like operator approvals) the
// authorization is signed and can be registered in the durable
// cross-process registry (FileSigningAuthorizationRegistry,
// src/shared-registry.mjs): a signer in ANOTHER process may then
// consume it — once per nonce/fingerprint pair, atomically, with
// replay refused from durable state. The trust model is conjunctive
// and fail-closed: serialized token alone = refused (no registry),
// registry record alone = refused (no valid signature against the
// pinned authorizer key), expired/revoked/wrong-network/tampered =
// refused, and a key-rotation/revocation status check
// (src/operator-key-registry.mjs, role 'signing-authorizer') can be
// wired in so a revoked authorizer key kills its outstanding
// authorizations at consumption time. Unsigned authorizations keep
// the legacy in-process-only behaviour, now with nonce + expiry
// enforced there too.
import * as S from '@stellar/stellar-sdk';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NETWORK } from './horizon.mjs';
import { normalizeAssetLabel } from './engines/guard.mjs';
import { validateNetworkPassphrase } from './validate.mjs';
import { canonicalJson } from './chain.mjs';
import { signOperatorPayload, verifyOperatorPayload, operatorKeyIdOf }
  from './operator-auth.mjs';
import { isBrandedAsync, isThenable, discardThenable } from './capability.mjs';

export const SIGNING_AUTHORIZATION_DOMAIN = 'signing-authorization';
export const DEFAULT_SIGNING_AUTHORIZATION_TTL_MS = 15 * 60 * 1000;
export const MAX_SIGNING_AUTHORIZATION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Transaction fingerprint for one bound step: the single value a
 * durable authorization binds and the registry burns. Network is an
 * explicit input (not just implied by the network-bound tx hash), so
 * the same envelope bytes authorized under one passphrase can never
 * be consumed under another.
 */
export function signingTxFingerprint(step, networkPassphrase) {
  return sha256(canonicalJson({
    v: 1, domain: SIGNING_AUTHORIZATION_DOMAIN,
    networkPassphrase: String(networkPassphrase ?? ''),
    signer: step?.signer ?? null,
    sequenceUsed: step?.sequenceUsed != null ? String(step.sequenceUsed) : null,
    envelopeSequence: step?.envelopeSequence != null
      ? String(step.envelopeSequence) : null,
    txHash: step?.txHash ?? null, xdrHash: step?.xdrHash ?? null,
    feeStroops: step?.feeStroops != null ? String(step.feeStroops) : null,
    operations: step?.operations ?? null,
  }));
}

const sha256 = s => createHash('sha256').update(s).digest('hex');

export function stroopsOf(value) {
  const m = /^(0|[1-9]\d*)(?:\.(\d{1,7}))?$/.exec(String(value ?? ''));
  return m ? BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0') || '0') : null;
}

function assetLabel(asset) {
  if (!asset) return null;
  if (typeof asset.isNative === 'function') {
    return asset.isNative() ? 'XLM' : `${asset.getCode()}:${asset.getIssuer()}`;
  }
  if (asset.code === 'XLM' && !asset.issuer) return 'XLM';
  return asset.code && asset.issuer ? `${asset.code}:${asset.issuer}` : null;
}

// Parse one envelope and report its security-relevant facts. Never
// throws on malformed input: unparseable = not bound = DO NOT SIGN.
export function inspectUnsignedXdr(xdr, networkPassphrase = NETWORK) {
  const fail = error => ({ ok: false, error });
  if (typeof xdr !== 'string' || !xdr.trim()) return fail('XDR is missing or not a string');
  if (xdr.length > 200_000) return fail('XDR exceeds sane envelope size');
  let tx;
  try {
    tx = S.TransactionBuilder.fromXDR(xdr, networkPassphrase);
  } catch (e) {
    return fail(`XDR does not parse as a Stellar envelope: ${e.message}`);
  }
  if (tx instanceof S.FeeBumpTransaction || tx.innerTransaction) {
    return fail('fee-bump envelope is not a fresh unsigned payment handoff');
  }
  if (!Array.isArray(tx.operations) || tx.operations.length === 0) {
    return fail('envelope carries no operations');
  }
  if (tx.operations.length > 100) return fail('envelope carries more than 100 operations');
  if ((tx.signatures || []).length > 0) {
    return fail('envelope already carries signatures; refusing duplicate signing');
  }
  const memoType = tx.memo?.type ?? 'none';
  if (!['none', 'text'].includes(memoType)) {
    return fail(`memo type ${memoType} is not bound by Aegis plans; refusing`);
  }
  const memo = memoType === 'text'
    ? Buffer.from(tx.memo.value ?? '').toString('utf8') : '';
  return {
    ok: true,
    source: tx.source,
    sequence: String(tx.sequence),
    feeStroops: String(tx.fee),
    memo,
    timeBounds: tx.timeBounds
      ? { minTime: String(tx.timeBounds.minTime ?? '0'),
          maxTime: String(tx.timeBounds.maxTime ?? '0') }
      : null,
    operations: tx.operations,
    // Transaction hash is network-bound: the same envelope bytes hash
    // differently under a different passphrase, which is exactly why
    // the passphrase is pinned before this hash means anything.
    // Buffer.from first: SDK hash() returns a Uint8Array, whose
    // toString('hex') silently ignores the encoding and yields
    // comma-separated decimal bytes, not hex (Fase 4 fix).
    txHash: Buffer.from(tx.hash()).toString('hex'),
    xdrHash: sha256(xdr),
  };
}

function bindStep(step, plan, ctx) {
  const errors = [];
  const err = detail => errors.push({ step: step.step, action: step.action, detail });
  const payments = step.payments || [];
  if (!step.signer || !S.StrKey.isValidEd25519PublicKey(step.signer)) {
    err('step signer is missing or not a G... account address');
    return { errors, bound: null };
  }
  const info = inspectUnsignedXdr(step.xdr, ctx.networkPassphrase);
  if (!info.ok) { err(info.error); return { errors, bound: null }; }

  // Account binding.
  if (info.source !== step.signer) {
    err(`envelope source ${info.source} does not match step signer ${step.signer}`);
  }
  // Sequence binding: envelope consumes sequenceUsed + 1.
  if (step.sequenceUsed == null) {
    err('UNVERIFIED: step carries XDR but no sequence metadata');
  } else {
    try {
      const want = BigInt(step.sequenceUsed) + 1n;
      if (BigInt(info.sequence) !== want) {
        err(`envelope sequence ${info.sequence} does not match sequenceUsed+1 (${want})`);
      }
    } catch { err('UNVERIFIED: invalid sequence metadata'); }
  }
  // Fee binding.
  const ops = info.operations.length;
  const fee = BigInt(info.feeStroops);
  if (fee < 100n * BigInt(ops)) err(`fee ${fee} stroops is below the 100/op network minimum`);
  if (fee > BigInt(ctx.maxFeePerOpStroops) * BigInt(ops)) {
    err(`fee ${fee} stroops exceeds the authorized cap ${ctx.maxFeePerOpStroops}/op; ` +
      'an inflated fee is tampering or an unapproved congestion bid');
  }
  // Timebounds binding.
  if (!info.timeBounds || info.timeBounds.maxTime === '0') {
    err('envelope has no maxTime; an unbounded envelope can land at any future time');
  } else {
    if (BigInt(info.timeBounds.maxTime) <= BigInt(ctx.nowSeconds)) {
      err('envelope timebounds have expired; rebuild, never sign stale XDR');
    }
    if (BigInt(info.timeBounds.minTime) > BigInt(ctx.nowSeconds)) {
      err('envelope minTime is in the future; not signable yet');
    }
  }
  // Memo binding.
  const paymentMemos = [...new Set(payments.map(p => p.memo ?? plan.memo ?? ''))];
  if (paymentMemos.length > 1) {
    err('step payments carry different memos but one envelope carries one memo');
  }
  const expectedMemo = payments.length ? (paymentMemos[0] ?? '') : (step.memo ?? '');
  if (Buffer.byteLength(String(expectedMemo), 'utf8') > 28) {
    err('expected memo exceeds 28 bytes; silent truncation would mislabel the payment');
  } else if (info.memo !== String(expectedMemo)) {
    err(`envelope memo "${info.memo}" does not match planned memo "${expectedMemo}"`);
  }

  // Operation binding: every envelope operation must be claimed by
  // the step metadata, in order, field for field.
  if (payments.length > 0) {
    if (ops !== payments.length) {
      err(`envelope carries ${ops} operation(s) for ${payments.length} planned payment(s); ` +
        'unaccounted operations are refused');
    }
    payments.forEach((p, i) => {
      const op = info.operations[i];
      if (!op) return;
      if (p.sender && p.sender !== step.signer) {
        err(`payment ${i} sender ${p.sender} does not match step signer ${step.signer}`);
      }
      if (op.source && op.source !== step.signer) {
        err(`operation ${i} source ${op.source} does not match step signer`);
      }
      const wantType = step.action === 'sender_parks_claimable_for_missing_account'
        ? 'createClaimableBalance'
        : step.action === 'sender_reissues_payments' ? 'payment' : null;
      if (wantType && op.type !== wantType) {
        err(`operation ${i} is ${op.type}, planned action requires ${wantType}`);
        return;
      }
      if (!['payment', 'createClaimableBalance'].includes(op.type)) {
        err(`operation ${i} type ${op.type} is not a bound Aegis payment operation; refusing`);
        return;
      }
      if (normalizeAssetLabel(assetLabel(op.asset) ?? '') !== normalizeAssetLabel(p.asset ?? '')) {
        err(`operation ${i} asset ${assetLabel(op.asset)} does not match planned ${p.asset}`);
      }
      const opStroops = stroopsOf(op.amount);
      const planStroops = stroopsOf(p.amount);
      if (opStroops === null || planStroops === null || opStroops <= 0n || opStroops !== planStroops) {
        err(`operation ${i} amount ${op.amount} does not match planned ${p.amount} exactly`);
      }
      if (op.type === 'payment' && op.destination !== p.destination) {
        err(`operation ${i} destination ${op.destination} does not match planned ${p.destination}`);
      }
      if (op.type === 'createClaimableBalance') {
        const claimants = op.claimants || [];
        const dests = claimants.map(c => c.destination ?? c._destination);
        if (claimants.length !== 1 || dests[0] !== p.destination) {
          err(`operation ${i} claimants ${JSON.stringify(dests)} do not match planned destination ${p.destination}`);
        }
        const pred = claimants[0]?.predicate ?? claimants[0]?._predicate;
        // SDK decodes predicates as objects ({before_relative_time:...});
        // only the exact unconditional predicate matches the plan (B4).
        const predOk = pred === 'unconditional' ||
          (pred && typeof pred === 'object' && Object.keys(pred).length === 1 &&
           pred.unconditional !== undefined);
        if (!predOk) {
          err(`operation ${i} claimant predicate ${JSON.stringify(pred)} is not the planned unconditional claim`);
        }
      }
    });
  } else if (step.action === 'recipient_adds_trustline' ||
             step.action === 'recipient_raises_trustline_limit') {
    if (ops !== 1 || info.operations[0]?.type !== 'changeTrust') {
      err('trustline step envelope must carry exactly one changeTrust operation');
    } else {
      const op = info.operations[0];
      if (op.source && op.source !== step.signer) {
        err('changeTrust source does not match step signer');
      }
      if (!step.asset) {
        err('UNVERIFIED: trustline step carries no asset metadata to bind the envelope against');
      } else if (normalizeAssetLabel(assetLabel(op.line) ?? '') !== normalizeAssetLabel(step.asset)) {
        err(`changeTrust asset ${assetLabel(op.line)} does not match planned ${step.asset}`);
      }
      const wantLimit = step.limit ?? '922337203685.4775807';
      if (stroopsOf(op.limit) !== stroopsOf(wantLimit)) {
        err(`changeTrust limit ${op.limit} does not match planned ${wantLimit}`);
      }
    }
  } else {
    err(`step action ${step.action} carries XDR with no payments and no bindable ` +
      'operation metadata; refusing to authorize unbound operations');
  }

  const boundStep = errors.length ? null : {
    step: step.step, action: step.action, signer: step.signer,
    sequenceUsed: String(step.sequenceUsed), envelopeSequence: info.sequence,
    txHash: info.txHash, xdrHash: info.xdrHash, feeStroops: info.feeStroops,
    operations: ops,
  };
  if (boundStep)
    boundStep.txFingerprint = signingTxFingerprint(boundStep, ctx.networkPassphrase);
  return { errors, bound: boundStep };
}

// Bind every XDR-carrying step of a plan to its metadata under a
// pinned network passphrase. Returns {bound, errors, steps,
// networkPassphrase}. bound=false means DO NOT SIGN, for any reason.
export function bindPlanXdr(plan, {
  expectedNetworkPassphrase = NETWORK,
  maxFeePerOpStroops = 100,
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  const errors = [];
  const net = validateNetworkPassphrase(expectedNetworkPassphrase, { allowCustom: true });
  if (!net.ok) {
    return { bound: false, networkPassphrase: null, steps: [],
      errors: net.errors.map(detail => ({ step: null, detail })) };
  }
  if (plan?.networkPassphrase && plan.networkPassphrase !== expectedNetworkPassphrase) {
    errors.push({ step: null,
      detail: `plan network passphrase "${plan.networkPassphrase}" does not match the ` +
        `pinned expected network "${expectedNetworkPassphrase}"; wrong-network signing refused` });
  }
  const steps = plan?.steps || [];
  const xdrSteps = steps.filter(s => s.xdr);
  if (!steps.length || !xdrSteps.length) {
    errors.push({ step: null,
      detail: 'empty plan: no unsigned XDR step to authorize is never READY' });
  }
  const seenXdr = new Map(), seenSeq = new Map();
  const boundSteps = [];
  for (const step of xdrSteps) {
    const { errors: stepErrors, bound } = bindStep(step, plan,
      { networkPassphrase: expectedNetworkPassphrase, maxFeePerOpStroops, nowSeconds });
    errors.push(...stepErrors);
    if (bound) {
      if (seenXdr.has(bound.xdrHash)) {
        errors.push({ step: step.step,
          detail: `duplicate envelope: step ${seenXdr.get(bound.xdrHash)} carries identical XDR; duplicate signing refused` });
      } else seenXdr.set(bound.xdrHash, step.step);
      const seqKey = `${bound.signer}:${bound.sequenceUsed}`;
      if (seenSeq.has(seqKey)) {
        errors.push({ step: step.step,
          detail: `duplicate signer sequence ${seqKey} also used by step ${seenSeq.get(seqKey)}` });
      } else seenSeq.set(seqKey, step.step);
      boundSteps.push(bound);
    }
  }
  return {
    bound: errors.length === 0,
    networkPassphrase: expectedNetworkPassphrase,
    network: net.network,
    steps: boundSteps,
    errors,
    detail: errors.length
      ? `DO NOT SIGN: XDR binding failed (${errors.length} error(s)). The envelope does not match the validated plan.`
      : `All ${boundSteps.length} envelope(s) bound to plan metadata under network "${expectedNetworkPassphrase}".`,
  };
}

// --- Signing authorization: nonce + expiry + fingerprint + signature --
// In-process registry (legacy unsigned path) plus the durable
// cross-process path (signed + registered). See module header.
const liveAuthorizations = new WeakMap(); // authorization object -> record
const consumedEnvelopes = new Set();      // `${passphrase}|${xdrHash}` burned forever
const HEX64 = /^[0-9a-f]{64}$/;

function normalizeAuthStep(step, networkPassphrase) {
  const s = {
    step: step?.step ?? null, action: step?.action ?? null,
    signer: step?.signer ?? null,
    sequenceUsed: step?.sequenceUsed != null ? String(step.sequenceUsed) : null,
    envelopeSequence: step?.envelopeSequence != null
      ? String(step.envelopeSequence) : null,
    txHash: step?.txHash ?? null, xdrHash: step?.xdrHash ?? null,
    feeStroops: step?.feeStroops != null ? String(step.feeStroops) : null,
    operations: step?.operations ?? null,
  };
  s.txFingerprint = step?.txFingerprint
    ?? signingTxFingerprint(s, networkPassphrase);
  return s;
}

// Exact body the digest covers and the authorizer signs (digest
// included in the signed payload, certificate-style). Any field
// added to an authorization must be added here or it is unauthenticated.
function authorizationBody(a) {
  return {
    v: 2, kind: 'aegis-signing-authorization',
    id: a.id, nonce: a.nonce, networkPassphrase: a.networkPassphrase,
    authorizerId: a.authorizerId ?? null,
    issuedAtMs: a.issuedAtMs, expiresAtMs: a.expiresAtMs,
    reservationIds: [...(a.reservationIds ?? [])],
    steps: (a.steps ?? []).map(s => normalizeAuthStep(s, a.networkPassphrase)),
  };
}
const authorizationDigest = body =>
  sha256(canonicalJson({ domain: SIGNING_AUTHORIZATION_DOMAIN, ...body }));

/**
 * Issue a one-time signing authorization for a bound plan.
 * Unsigned (default): in-process only, nonce + expiry enforced here.
 * Signed (authorizerId + authorizerPrivateKey, key held outside the
 * repo): portable proof of issuance; register it with
 * registerSigningAuthorization (or pass `registry` here) so a signer
 * in another process can consume it exactly once from durable state.
 * Registration conflict with `registry` throws — the authorization
 * was not durably recorded and must not be handed to a signer.
 */
export function issueSigningAuthorization({ binding, reservationIds = [],
    authorizerId = null, authorizerPrivateKey = null,
    issuedAtMs = Date.now(), ttlMs = DEFAULT_SIGNING_AUTHORIZATION_TTL_MS,
    expiresAtMs = null, nonce = null, registry = null } = {}) {
  if (!binding?.bound) throw new Error('cannot issue signing authorization for an unbound plan');
  if (!Array.isArray(binding.steps) || binding.steps.length === 0)
    throw new Error('cannot issue signing authorization with no bound steps');
  if (!Number.isFinite(issuedAtMs))
    throw new TypeError('issueSigningAuthorization requires a finite issuedAtMs');
  const expiry = expiresAtMs ?? (issuedAtMs + ttlMs);
  if (!Number.isFinite(expiry) || expiry <= issuedAtMs)
    throw new TypeError('signing authorization expiry must be after issuance (authorizations must expire)');
  if (expiry - issuedAtMs > MAX_SIGNING_AUTHORIZATION_TTL_MS)
    throw new TypeError(`signing authorization TTL exceeds the ${MAX_SIGNING_AUTHORIZATION_TTL_MS}ms cap; a gate verdict is fresh evidence, not a standing permission — re-run the gate instead`);
  if (!!authorizerId !== !!authorizerPrivateKey)
    throw new TypeError('authorizerId and authorizerPrivateKey must be supplied together (signed durable authorization) or not at all (in-process only)');
  const authNonce = nonce ?? randomBytes(32).toString('hex');
  if (!HEX64.test(authNonce))
    throw new TypeError('signing authorization nonce must be 64 hex chars (32 random bytes)');
  const body = authorizationBody({
    id: randomUUID(), nonce: authNonce,
    networkPassphrase: binding.networkPassphrase, authorizerId,
    issuedAtMs, expiresAtMs: expiry, reservationIds,
    steps: binding.steps,
  });
  const fps = new Set();
  for (const s of body.steps) {
    if (!HEX64.test(s.txHash ?? '') || !HEX64.test(s.xdrHash ?? '')
        || s.txFingerprint !== signingTxFingerprint(s, body.networkPassphrase))
      throw new Error('bound step fingerprint/hash mismatch; refusing to authorize an inconsistently bound envelope');
    if (fps.has(s.txFingerprint))
      throw new Error('duplicate transaction fingerprint in one authorization; refusing');
    fps.add(s.txFingerprint);
  }
  const digest = authorizationDigest(body);
  const signature = authorizerPrivateKey
    ? signOperatorPayload(SIGNING_AUTHORIZATION_DOMAIN,
        { ...body, digest }, authorizerPrivateKey)
    : null;
  const authorization = Object.freeze({
    ...body, digest, signature,
    reservationIds: [...body.reservationIds],
    steps: body.steps.map(s => Object.freeze({ ...s })),
    durable: !!signature,
    consumableInProcessOnly: !signature,
    note: signature
      ? 'Signed one-time authorization. Cross-process consumption additionally requires registration in the durable authorization registry and a pinned authorizer key; this token alone does not authorize signing.'
      : 'One-time, in-process authorization. A serialized copy does not authorize signing; re-run verifyBeforeSigning in the signing process, or issue a signed authorization and register it durably.',
  });
  liveAuthorizations.set(authorization, {
    digest, nonce: authNonce, networkPassphrase: body.networkPassphrase,
    authorizerId, issuedAtMs, expiresAtMs: expiry, registered: false,
    byXdrHash: new Map(body.steps.map(s => [s.xdrHash, s])),
  });
  if (registry != null) {
    const registered = registerSigningAuthorization(
      authorization, registry, { nowMs: issuedAtMs });
    if (!registered.ok)
      throw new Error(`durable authorization registration refused (${registered.reason}): ${registered.detail ?? ''}`);
  }
  return authorization;
}

export function isLiveSigningAuthorization(value) {
  const auth = value?.kind === 'aegis-signing-authorization' ? value : value?.authorization;
  return !!auth && liveAuthorizations.has(auth);
}

/** Plain durable-registry record for an authorization. */
export function signingAuthorizationRecord(authorization) {
  const a = authorization?.kind === 'aegis-signing-authorization'
    ? authorization : authorization?.authorization;
  if (!a) throw new TypeError('signingAuthorizationRecord requires an authorization');
  const body = authorizationBody(a);
  return {
    id: body.id, nonce: body.nonce, digest: a.digest,
    authorizerId: body.authorizerId,
    networkPassphrase: body.networkPassphrase,
    issuedAtMs: body.issuedAtMs, expiresAtMs: body.expiresAtMs,
    reservationIds: body.reservationIds, steps: body.steps,
  };
}

/**
 * Register a live signed authorization in the durable registry
 * (FileSigningAuthorizationRegistry or same interface). Registration
 * is the issuer-side half of cross-process consumption and must
 * happen in the issuing process: only a live authorization object
 * can be registered, so a serialized/forged token cannot squat a
 * fingerprint in the registry and block the genuine authorization.
 * Returns the registry result {ok} / {ok:false, reason, detail};
 * registry corruption/lock failure throws (fail-closed).
 */
export function registerSigningAuthorization(authorization, registry,
    { nowMs = Date.now() } = {}) {
  const auth = authorization?.kind === 'aegis-signing-authorization'
    ? authorization : authorization?.authorization;
  const record = auth ? liveAuthorizations.get(auth) : null;
  if (!record)
    throw new Error('only a live authorization issued in this process can be registered durably');
  if (!auth.signature)
    throw new Error('unsigned authorization cannot be registered durably; supply authorizerId + authorizerPrivateKey at issuance so other processes can verify it against a pinned key');
  if (typeof registry?.register !== 'function')
    throw new TypeError('authorization registry is malformed (no register(record)); refusing');
  if (isBrandedAsync(registry))
    throw new TypeError('async (PostgreSQL) authorization registry cannot be used from the synchronous registerSigningAuthorization; use registerSigningAuthorizationAsync (refusing before any registry write)');
  const result = registry.register(
    signingAuthorizationRecord(auth), { nowMs });
  if (isThenable(result)) {
    discardThenable(result);
    throw new TypeError('authorization registry returned a Promise to the synchronous registerSigningAuthorization; use registerSigningAuthorizationAsync (fail-closed)');
  }
  if (result?.ok) record.registered = true;
  return result;
}

/** Async twin of registerSigningAuthorization for PostgreSQL
 *  registries: identical live/signed preconditions, registry
 *  register() is awaited and its verdict honoured. */
export async function registerSigningAuthorizationAsync(authorization, registry,
    { nowMs = Date.now() } = {}) {
  const auth = authorization?.kind === 'aegis-signing-authorization'
    ? authorization : authorization?.authorization;
  const record = auth ? liveAuthorizations.get(auth) : null;
  if (!record)
    throw new Error('only a live authorization issued in this process can be registered durably');
  if (!auth.signature)
    throw new Error('unsigned authorization cannot be registered durably; supply authorizerId + authorizerPrivateKey at issuance so other processes can verify it against a pinned key');
  if (typeof registry?.register !== 'function')
    throw new TypeError('authorization registry is malformed (no register(record)); refusing');
  const result = await registry.register(
    signingAuthorizationRecord(auth), { nowMs });
  if (result?.ok) record.registered = true;
  return result;
}

function keyStatusRefusal(keyStatusCheck, auth, nowMs) {
  // Rotation/revocation integration. Checker contract (see
  // signingAuthorizerStatusCheck in src/operator-key-registry.mjs):
  // ({role, subjectId, keyValue, keyId, atMs}) ->
  // {trusted, status, reasons} | boolean.
  //  * At issuance the key must have been trusted: an authorization
  //    signed after rotation-away, before registration, or inside a
  //    compromise window never verifies.
  //  * At consumption a REVOKED key kills its outstanding
  //    authorizations even if they were issued before the compromise
  //    window (unlike historical certificates): revocation is the
  //    operator saying "stop trusting this key now". Scheduled
  //    rotation alone does not kill a short-lived authorization
  //    issued before the cutover.
  const base = { role: 'signing-authorizer', subjectId: auth.authorizerId,
    keyValue: auth.signature?.publicKeyHex ?? null,
    keyId: auth.signature?.publicKeyHex
      ? operatorKeyIdOf(auth.signature.publicKeyHex) : null,
    authorization: auth };
  let atIssue, atNow;
  try {
    atIssue = keyStatusCheck({ ...base, atMs: auth.issuedAtMs, nowMs });
    atNow = keyStatusCheck({ ...base, atMs: nowMs, nowMs });
  } catch {
    return { code: 'AUTHORIZER_KEY_STATUS_UNAVAILABLE',
      reason: 'authorizer key status check failed (fail-closed); refusing to sign' };
  }
  if (isThenable(atIssue) || isThenable(atNow)) {
    discardThenable(atIssue); discardThenable(atNow);
    return { code: 'AUTHORIZER_KEY_STATUS_UNAVAILABLE',
      reason: 'authorizer key status check returned a Promise to a synchronous consumer (fail-closed); refusing to sign' };
  }
  const trustedOf = r => r === true || r?.trusted === true;
  if (!trustedOf(atIssue))
    return { code: 'AUTHORIZER_KEY_NOT_TRUSTED_AT_ISSUANCE',
      reason: `authorizer key was not trusted at issuance (${atIssue?.status ?? 'untrusted'}: ${(atIssue?.reasons ?? []).join(', ') || 'no reason given'})` };
  const nowStatus = typeof atNow === 'object' ? atNow?.status : null;
  const nowReasons = typeof atNow === 'object' ? (atNow?.reasons ?? []) : [];
  if (nowStatus === 'revoked' || nowStatus === 'revoked-after-issuance'
      || nowReasons.some(r => /^KEY_(REVOKED|COMPROMISED)/.test(r)))
    return { code: 'AUTHORIZER_KEY_REVOKED',
      reason: `authorizer key has been revoked (${nowReasons.join(', ') || nowStatus}); outstanding authorizations from it are refused` };
  if (atNow === false || nowStatus === 'unknown'
      || nowStatus === 'registry-unverified')
    return { code: 'AUTHORIZER_KEY_NOT_TRUSTED',
      reason: `authorizer key trust cannot be established now (${nowStatus ?? 'untrusted'}); refusing (fail-closed)` };
  return null;
}

/**
 * Pure verification of a (possibly serialized) signed authorization:
 * shape, digest, Ed25519 signature against the PINNED authorizer key,
 * network binding, expiry/not-yet-valid, per-step fingerprint
 * recomputation, presented-envelope binding (hash + parsed tx hash +
 * signer + envelope timebounds), and optional key
 * rotation/revocation status. Does NOT consume anything: consumption
 * is the registry's atomic check-and-mark in
 * consumeSigningAuthorization, so a rejected attempt burns nothing.
 */
export function verifySigningAuthorization(value, {
    xdr = null, networkPassphrase = null, trustedAuthorizers = null,
    keyStatusCheck = null, nowMs = Date.now(), clockSkewMs = 60_000 } = {}) {
  const auth = value?.kind === 'aegis-signing-authorization' ? value : value?.authorization;
  const refuse = (code, reason) => ({ ok: false, code, reason });
  if (!Number.isFinite(nowMs) || !Number.isFinite(clockSkewMs)
      || clockSkewMs < 0)
    return refuse('MALFORMED_AUTHORIZATION',
      'a finite nowMs and non-negative clockSkewMs are required (expiry cannot be checked against NaN)');
  if (!auth || auth.v !== 2 || typeof auth.id !== 'string' || !auth.id
      || !HEX64.test(auth.nonce ?? '')
      || !HEX64.test(auth.digest ?? '') || !auth.networkPassphrase
      || (auth.reservationIds != null && !Array.isArray(auth.reservationIds))
      || !Array.isArray(auth.steps) || auth.steps.length === 0
      || auth.steps.some(s => !s || typeof s !== 'object' || Array.isArray(s))
      || !Number.isFinite(auth.issuedAtMs) || !Number.isFinite(auth.expiresAtMs)
      || auth.expiresAtMs <= auth.issuedAtMs)
    return refuse('MALFORMED_AUTHORIZATION',
      'not a well-formed v2 signing authorization (nonce/digest/network/steps/expiry required)');
  if (auth.expiresAtMs - auth.issuedAtMs > MAX_SIGNING_AUTHORIZATION_TTL_MS)
    return refuse('AUTHORIZATION_TTL_EXCESSIVE',
      'authorization validity window exceeds the cap; refusing a standing permission');
  if (networkPassphrase && networkPassphrase !== auth.networkPassphrase)
    return refuse('NETWORK_MISMATCH',
      `network mismatch: authorization is for "${auth.networkPassphrase}", wallet is pinned to "${networkPassphrase}"`);
  if (nowMs > auth.expiresAtMs)
    return refuse('AUTHORIZATION_EXPIRED',
      'signing authorization has expired; re-run verifyBeforeSigning for a fresh authorization (expiry does not burn the envelope)');
  if (auth.issuedAtMs > nowMs + clockSkewMs)
    return refuse('AUTHORIZATION_NOT_YET_VALID',
      'signing authorization was issued in the future beyond clock skew; refusing');
  if (!auth.authorizerId || !auth.signature)
    return refuse('UNSIGNED_AUTHORIZATION',
      'unsigned authorization is in-process only; a serialized copy does not authorize signing in another process');
  const body = authorizationBody(auth);
  if (authorizationDigest(body) !== auth.digest)
    return refuse('AUTHORIZATION_DIGEST_MISMATCH',
      'authorization digest does not match its body (tampered after issuance)');
  for (const s of body.steps)
    if (s.txFingerprint !== signingTxFingerprint(s, auth.networkPassphrase))
      return refuse('FINGERPRINT_MISMATCH',
        'step transaction fingerprint does not recompute from the bound fields (tampered)');
  const trusted = trustedAuthorizers?.[auth.authorizerId];
  if (!trusted)
    return refuse('TRUSTED_AUTHORIZER_NOT_CONFIGURED',
      `no pinned trusted key for authorizer "${auth.authorizerId}"; a self-embedded key proves nothing (fail-closed)`);
  const v = verifyOperatorPayload(SIGNING_AUTHORIZATION_DOMAIN,
    { ...body, digest: auth.digest }, auth.signature, trusted);
  if (!v.ok)
    return refuse(v.reason,
      `authorizer signature does not verify against the pinned key (${v.reason})`);
  if (keyStatusCheck != null) {
    if (typeof keyStatusCheck !== 'function')
      return refuse('AUTHORIZER_KEY_STATUS_UNAVAILABLE',
        'key status check is malformed (fail-closed); refusing to sign');
    const refusal = keyStatusRefusal(keyStatusCheck, auth, nowMs);
    if (refusal) return refuse(refusal.code, refusal.reason);
  }
  let step = null;
  if (xdr != null) {
    if (typeof xdr !== 'string' || !xdr)
      return refuse('XDR_REQUIRED', 'xdr is required');
    const xdrHash = sha256(xdr);
    step = body.steps.find(s => s.xdrHash === xdrHash) ?? null;
    if (!step)
      return refuse('ENVELOPE_NOT_AUTHORIZED',
        'envelope was not authorized by this authorization (XDR tampered after validation, or a different envelope substituted)');
    const info = inspectUnsignedXdr(xdr, auth.networkPassphrase);
    if (!info.ok)
      return refuse('ENVELOPE_NOT_SIGNABLE', info.error);
    if (info.txHash !== step.txHash || info.source !== step.signer)
      return refuse('FINGERPRINT_MISMATCH',
        'presented envelope does not match the authorized transaction fingerprint (tx hash / signer mismatch under the bound network)');
    if (info.timeBounds && info.timeBounds.maxTime !== '0'
        && BigInt(info.timeBounds.maxTime) * 1000n <= BigInt(Math.floor(nowMs)))
      return refuse('ENVELOPE_EXPIRED',
        'envelope timebounds have expired; rebuild, never sign stale XDR');
  }
  return { ok: true, reason: 'AUTHORIZATION_VERIFIED', authorization: auth,
    step, nonce: auth.nonce, digest: auth.digest,
    networkPassphrase: auth.networkPassphrase,
    authorizerId: auth.authorizerId, expiresAtMs: auth.expiresAtMs };
}

// Consume the authorization for one exact envelope. Burning happens
// here, before any wallet call, so concurrent or repeated attempts
// with the same envelope — under this or a re-issued authorization —
// are refused. Returns {ok} or {ok:false, code, reason}.
//
// Scopes, strongest first:
//  * authorizationRegistry (durable, Fase 4): atomic nonce+fingerprint
//    consumption across processes. Required for a serialized signed
//    authorization; also enforced for a live one when supplied (the
//    authorization must have been registered — an unregistered live
//    authorization presented with a registry is refused, never
//    silently downgraded to in-process). Requires trustedAuthorizers
//    for the serialized path; for the live path the signature/trust
//    checks run whenever trustedAuthorizers/keyStatusCheck are
//    supplied, so revocation is honoured in-process too.
//  * burnRegistry (P1-2 legacy): shared envelope burn, recorded
//    after the authorization registry when both are supplied. The
//    two stores cannot be updated atomically together; the order is
//    chosen so every failure direction burns more, never less
//    (authorization consumed + burn conflict = refused, envelope
//    dead in the durable registry). Prefer the authorization
//    registry alone for multi-process signers.
//  * neither: in-process only (nonce + expiry + envelope burn).
//
// Synchronous vs async registries (hardening 9/10): the synchronous
// consumeSigningAuthorization REFUSES branded-async (PostgreSQL)
// registries before any registry call, and fails closed if an
// unbranded registry returns a Promise (an un-awaited burn() Promise
// is truthy and previously read as "burned OK", letting a duplicate
// envelope through; an un-awaited consume() would burn durable
// state while the sync call refused). Async registries go through
// consumeSigningAuthorizationAsync, which runs the identical
// preparation checks first (nothing is consumed on a local refusal)
// and only then awaits the registry writes in the same order.
function prepareConsumption(value, {
    xdr, networkPassphrase = null, burnRegistry = null,
    authorizationRegistry = null, trustedAuthorizers = null,
    keyStatusCheck = null, nowMs = Date.now() } = {}, { allowAsync }) {
  const auth = value?.kind === 'aegis-signing-authorization' ? value : value?.authorization;
  const record = auth ? liveAuthorizations.get(auth) : null;
  const refuse = (code, reason) => ({ refusal: { ok: false, code, reason } });
  if (!record && authorizationRegistry == null) {
    return refuse('NO_LIVE_AUTHORIZATION',
      'no live signing authorization: a plain {ok:true} verdict, ' +
      'a serialized copy, or a gate run in another process does not authorize signing; ' +
      'run verifyBeforeSigning in this process, or present a signed authorization ' +
      'registered in the durable authorization registry with a pinned authorizer key');
  }
  if (typeof xdr !== 'string' || !xdr)
    return refuse('XDR_REQUIRED', 'xdr is required');
  if (!Number.isFinite(nowMs))
    return refuse('MALFORMED_CONSUMPTION',
      'a finite nowMs is required (expiry cannot be checked against NaN)');
  if (authorizationRegistry != null
      && typeof authorizationRegistry.consume !== 'function')
    return refuse('AUTHORIZATION_REGISTRY_MALFORMED',
      'durable authorization registry is malformed (no consume()); refusing to sign without atomically recorded consumption (fail-closed)');
  if (burnRegistry != null && typeof burnRegistry.burn !== 'function')
    return refuse('BURN_REGISTRY_MALFORMED',
      'shared burn registry is malformed (no burn(key)); refusing to sign without a recorded burn');
  if (!allowAsync
      && (isBrandedAsync(authorizationRegistry) || isBrandedAsync(burnRegistry)))
    return refuse('ASYNC_REGISTRY_REQUIRES_ASYNC_API',
      'async (PostgreSQL) registry supplied to synchronous consumeSigningAuthorization; use consumeSigningAuthorizationAsync (refused before any registry write, nothing burned)');
  const xdrHash = sha256(xdr);
  let step, digest, authNetwork, nonce, authorizerId, expiresAtMs;
  if (record) {
    if (networkPassphrase && networkPassphrase !== record.networkPassphrase)
      return refuse('NETWORK_MISMATCH',
        `network mismatch: authorization is for "${record.networkPassphrase}", wallet is pinned to "${networkPassphrase}"`);
    if (nowMs > record.expiresAtMs)
      return refuse('AUTHORIZATION_EXPIRED',
        'signing authorization has expired; re-run verifyBeforeSigning for a fresh authorization (expiry does not burn the envelope)');
    if (record.issuedAtMs > nowMs + 60_000)
      return refuse('AUTHORIZATION_NOT_YET_VALID',
        'signing authorization was issued in the future beyond clock skew; refusing');
    step = record.byXdrHash.get(xdrHash);
    if (!step)
      return refuse('ENVELOPE_NOT_AUTHORIZED',
        'envelope was not authorized by this gate verdict ' +
        '(XDR tampered after validation, or a different envelope substituted)');
    ({ digest, nonce, authorizerId, expiresAtMs } = record);
    authNetwork = record.networkPassphrase;
    if (trustedAuthorizers != null || keyStatusCheck != null) {
      const v = verifySigningAuthorization(auth, { xdr, networkPassphrase,
        trustedAuthorizers, keyStatusCheck, nowMs });
      if (!v.ok) return refuse(v.code, v.reason);
    }
    if (authorizationRegistry != null && !auth.signature)
      return refuse('UNSIGNED_AUTHORIZATION',
        'unsigned authorization cannot be consumed through the durable registry; issue a signed authorization and register it first (fail-closed)');
  } else {
    const v = verifySigningAuthorization(auth, { xdr, networkPassphrase,
      trustedAuthorizers, keyStatusCheck, nowMs });
    if (!v.ok) return refuse(v.code, v.reason);
    step = v.step; digest = v.digest; nonce = v.nonce;
    authorizerId = v.authorizerId; expiresAtMs = v.expiresAtMs;
    authNetwork = v.networkPassphrase;
  }
  const burnKey = `${authNetwork}|${xdrHash}`;
  if (consumedEnvelopes.has(burnKey)) {
    return refuse('DUPLICATE_SIGNING',
      'duplicate signing refused: this exact envelope was already consumed for signing in this process');
  }
  return { ctx: { step, digest, authNetwork, nonce, authorizerId,
    expiresAtMs, xdrHash, burnKey, nowMs,
    authorizationRegistry, burnRegistry } };
}

const consumptionRefusal = (code, reason) => ({ ok: false, code, reason });
function finishConsumption(ctx) {
  consumedEnvelopes.add(ctx.burnKey);
  return { ok: true, step: ctx.step, digest: ctx.digest,
    nonce: ctx.nonce, authorizerId: ctx.authorizerId,
    expiresAtMs: ctx.expiresAtMs,
    txFingerprint: ctx.step.txFingerprint,
    networkPassphrase: ctx.authNetwork,
    burnScope: ctx.authorizationRegistry ? 'durable-authorization-registry'
      : ctx.burnRegistry ? 'shared-registry' : 'in-process' };
}
function authorizationConsumptionRefusal(ctx, consumed) {
  if (consumed?.reason === 'FINGERPRINT_ALREADY_CONSUMED')
    consumedEnvelopes.add(ctx.burnKey);
  return consumptionRefusal(
    consumed?.reason ?? 'AUTHORIZATION_CONSUMPTION_REFUSED',
    `durable authorization consumption refused (${consumed?.reason ?? 'unknown'}): ${consumed?.detail ?? 'replay or unregistered authorization'}`);
}

export function consumeSigningAuthorization(value, opts = {}) {
  const { refusal, ctx } = prepareConsumption(value, opts,
    { allowAsync: false });
  if (refusal) return refusal;
  if (ctx.authorizationRegistry != null) {
    let consumed;
    try {
      consumed = ctx.authorizationRegistry.consume({
        nonce: ctx.nonce, txFingerprint: ctx.step.txFingerprint,
        xdrHash: ctx.xdrHash, networkPassphrase: ctx.authNetwork,
        digest: ctx.digest, nowMs: ctx.nowMs });
    } catch {
      return consumptionRefusal('AUTHORIZATION_REGISTRY_UNAVAILABLE',
        'durable authorization registry unavailable (lock/corruption); refusing to sign without atomically recorded consumption (fail-closed)');
    }
    if (isThenable(consumed)) {
      discardThenable(consumed);
      consumedEnvelopes.add(ctx.burnKey);
      return consumptionRefusal('ASYNC_REGISTRY_REQUIRES_ASYNC_API',
        'authorization registry returned a Promise to the synchronous consumer; use consumeSigningAuthorizationAsync (fail-closed, envelope burned locally)');
    }
    if (!consumed?.ok) return authorizationConsumptionRefusal(ctx, consumed);
  }
  if (ctx.burnRegistry != null) {
    let burned;
    try { burned = ctx.burnRegistry.burn(ctx.burnKey); }
    catch {
      consumedEnvelopes.add(ctx.burnKey);
      return consumptionRefusal('BURN_REGISTRY_UNAVAILABLE',
        'shared burn registry unavailable (lock/corruption); ' +
        'refusing to sign without a durably recorded burn (fail-closed)');
    }
    if (isThenable(burned)) {
      discardThenable(burned);
      consumedEnvelopes.add(ctx.burnKey);
      return consumptionRefusal('ASYNC_REGISTRY_REQUIRES_ASYNC_API',
        'burn registry returned a Promise to the synchronous consumer; use consumeSigningAuthorizationAsync (fail-closed, envelope burned locally)');
    }
    if (!burned) {
      consumedEnvelopes.add(ctx.burnKey);
      return consumptionRefusal('DUPLICATE_SIGNING',
        'duplicate signing refused: this exact envelope was ' +
        'already burned in the shared signing-burn registry (another instance/process consumed it)');
    }
  }
  return finishConsumption(ctx);
}

/** Async twin of consumeSigningAuthorization for PostgreSQL
 *  registries. Identical preparation/refusal semantics; registry
 *  consume()/burn() are awaited and their verdicts honoured. A
 *  registry error after preparation burns the envelope locally and
 *  refuses (fail-closed: the durable write may have landed). */
export async function consumeSigningAuthorizationAsync(value, opts = {}) {
  const { refusal, ctx } = prepareConsumption(value, opts,
    { allowAsync: true });
  if (refusal) return refusal;
  if (ctx.authorizationRegistry != null) {
    let consumed;
    try {
      consumed = await ctx.authorizationRegistry.consume({
        nonce: ctx.nonce, txFingerprint: ctx.step.txFingerprint,
        xdrHash: ctx.xdrHash, networkPassphrase: ctx.authNetwork,
        digest: ctx.digest, nowMs: ctx.nowMs });
    } catch {
      consumedEnvelopes.add(ctx.burnKey);
      return consumptionRefusal('AUTHORIZATION_REGISTRY_UNAVAILABLE',
        'durable authorization registry unavailable; refusing to sign without atomically recorded consumption (fail-closed, envelope burned locally)');
    }
    if (!consumed?.ok) return authorizationConsumptionRefusal(ctx, consumed);
  }
  if (ctx.burnRegistry != null) {
    let burned;
    try { burned = await ctx.burnRegistry.burn(ctx.burnKey); }
    catch {
      consumedEnvelopes.add(ctx.burnKey);
      return consumptionRefusal('BURN_REGISTRY_UNAVAILABLE',
        'shared burn registry unavailable; refusing to sign without a durably recorded burn (fail-closed, envelope burned locally)');
    }
    if (!burned) {
      consumedEnvelopes.add(ctx.burnKey);
      return consumptionRefusal('DUPLICATE_SIGNING',
        'duplicate signing refused: this exact envelope was ' +
        'already burned in the shared signing-burn registry (another instance/process consumed it)');
    }
  }
  return finishConsumption(ctx);
}
