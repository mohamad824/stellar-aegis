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
// re-signing the same bytes. Honest limit: the registry is
// in-process. A signer in another process must re-run the gate there;
// a serialized verdict alone never authorizes signing anywhere.
import * as S from '@stellar/stellar-sdk';
import { createHash, randomUUID } from 'node:crypto';
import { NETWORK } from './horizon.mjs';
import { normalizeAssetLabel } from './engines/guard.mjs';
import { validateNetworkPassphrase } from './validate.mjs';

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
    txHash: tx.hash().toString('hex'),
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

  return {
    errors,
    bound: errors.length ? null : {
      step: step.step, action: step.action, signer: step.signer,
      sequenceUsed: String(step.sequenceUsed), envelopeSequence: info.sequence,
      txHash: info.txHash, xdrHash: info.xdrHash, feeStroops: info.feeStroops,
      operations: ops,
    },
  };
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

// --- One-time signing authorization registry (in-process) -----------
const liveAuthorizations = new WeakMap(); // authorization object -> record
const consumedEnvelopes = new Set();      // `${passphrase}|${xdrHash}` burned forever

export function issueSigningAuthorization({ binding, reservationIds = [] }) {
  if (!binding?.bound) throw new Error('cannot issue signing authorization for an unbound plan');
  const digest = sha256(JSON.stringify({
    v: 1, networkPassphrase: binding.networkPassphrase,
    reservationIds: [...reservationIds].sort(),
    steps: binding.steps.map(s => [s.step, s.signer, s.sequenceUsed, s.txHash, s.xdrHash]),
  }));
  const authorization = Object.freeze({
    kind: 'aegis-signing-authorization',
    id: randomUUID(),
    digest,
    networkPassphrase: binding.networkPassphrase,
    reservationIds: [...reservationIds],
    steps: binding.steps.map(s => ({ ...s })),
    consumableInProcessOnly: true,
    note: 'One-time, in-process authorization. A serialized copy does not authorize ' +
      'signing; re-run verifyBeforeSigning in the signing process.',
  });
  liveAuthorizations.set(authorization, {
    digest, networkPassphrase: binding.networkPassphrase,
    byXdrHash: new Map(binding.steps.map(s => [s.xdrHash, s])),
  });
  return authorization;
}

export function isLiveSigningAuthorization(value) {
  const auth = value?.kind === 'aegis-signing-authorization' ? value : value?.authorization;
  return !!auth && liveAuthorizations.has(auth);
}

// Consume the authorization for one exact envelope. Burning happens
// here, before any wallet call, so concurrent or repeated attempts
// with the same envelope — under this or a re-issued authorization —
// are refused. Returns {ok} or {ok:false, reason}.
//
// P1-2 shared burn registry: pass `burnRegistry` (duck-typed
// {burn(key)->bool}; FileSigningBurnRegistry from
// src/shared-registry.mjs for cross-process persistence) and the
// burn is recorded there atomically BEFORE the in-process set, so a
// second signer process sharing the registry file sees the envelope
// as burned and refuses. Registry conflict (already burned) and
// registry failure (lock timeout/corrupt file) both refuse — never
// sign on an unrecorded burn. Without a registry the burn is
// in-process only (the pre-P1 behaviour, now explicit).
export function consumeSigningAuthorization(value, { xdr, networkPassphrase = null, burnRegistry = null } = {}) {
  const auth = value?.kind === 'aegis-signing-authorization' ? value : value?.authorization;
  const record = auth ? liveAuthorizations.get(auth) : null;
  if (!record) {
    return { ok: false, reason: 'no live signing authorization: a plain {ok:true} verdict, ' +
      'a serialized copy, or a gate run in another process does not authorize signing; ' +
      'run verifyBeforeSigning in this process' };
  }
  if (networkPassphrase && networkPassphrase !== record.networkPassphrase) {
    return { ok: false, reason: `network mismatch: authorization is for "${record.networkPassphrase}", ` +
      `wallet is pinned to "${networkPassphrase}"` };
  }
  if (typeof xdr !== 'string' || !xdr) return { ok: false, reason: 'xdr is required' };
  const xdrHash = sha256(xdr);
  const step = record.byXdrHash.get(xdrHash);
  if (!step) {
    return { ok: false, reason: 'envelope was not authorized by this gate verdict ' +
      '(XDR tampered after validation, or a different envelope substituted)' };
  }
  const burnKey = `${record.networkPassphrase}|${xdrHash}`;
  if (consumedEnvelopes.has(burnKey)) {
    return { ok: false, reason: 'duplicate signing refused: this exact envelope was ' +
      'already consumed for signing in this process' };
  }
  if (burnRegistry != null) {
    if (typeof burnRegistry.burn !== 'function')
      return { ok: false, reason: 'shared burn registry is malformed (no burn(key)); refusing to sign without a recorded burn' };
    let burned;
    try { burned = burnRegistry.burn(burnKey); }
    catch {
      return { ok: false, reason: 'shared burn registry unavailable (lock/corruption); ' +
        'refusing to sign without a durably recorded burn (fail-closed)' };
    }
    if (!burned) {
      consumedEnvelopes.add(burnKey); // align local view with shared truth
      return { ok: false, reason: 'duplicate signing refused: this exact envelope was ' +
        'already burned in the shared signing-burn registry (another instance/process consumed it)' };
    }
  }
  consumedEnvelopes.add(burnKey);
  return { ok: true, step, digest: record.digest, networkPassphrase: record.networkPassphrase,
    burnScope: burnRegistry ? 'shared-registry' : 'in-process' };
}
