// Deployment-mode resolution + structured permissive-mode warnings
// (26 Dec 2026). The historical default is permissive single-operator:
// a plain unsigned policy object is accepted. That is safe only when
// ONE operator controls the policy; forgetting to set
// deploymentMode:'multi-operator' in a multi-operator deployment
// silently runs the weak configuration. Defences, in order:
//  1. Every permissive evaluation carries a structured high-severity
//     warning in its result (and via onWarning) — never silent.
//  2. PRAESIDIUM_DEPLOYMENT_MODE sets the deployment default once
//     (multi-operator | strict | single-operator).
//  3. PRAESIDIUM_STRICT_DEFAULT=1 makes 'strict' the default when no
//     mode is named anywhere (strict-default deployment).
//  4. requireExplicitDeploymentMode (or
//     PRAESIDIUM_REQUIRE_EXPLICIT_DEPLOYMENT_MODE=1) fails closed
//     when no mode is configured at all — explicit config or DENY.
export const DEPLOYMENT_MODES = ['single-operator', 'multi-operator', 'strict'];

/** Strict env boolean (hardening 9/10): '1'/'true' (trimmed,
 *  case-insensitive) is true; '0'/'false'/''/unset is false;
 *  anything else ('yes', 'on', '2', ...) is MALFORMED and fails
 *  closed — previously PRAESIDIUM_PRODUCTION=true, NODE_ENV=
 *  Production, or surrounding whitespace silently disabled the
 *  production gate. Returns true/false, throws TypeError on junk. */
export function parseEnvBoolean(value, name = 'env boolean') {
  if (value == null) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string')
    throw new TypeError(`${name} must be '1'/'true'/'0'/'false', got ${typeof value} (fail-closed)`);
  const v = value.trim().toLowerCase();
  if (v === '' || v === '0' || v === 'false') return false;
  if (v === '1' || v === 'true') return true;
  throw new TypeError(`${name}="${value}" is not a recognized boolean ('1'/'true'/'0'/'false'); refusing to guess (fail-closed)`);
}

/** Production declaration: PRAESIDIUM_PRODUCTION strict boolean, or
 *  NODE_ENV=production (trimmed, case-insensitive). */
export function isProductionEnv(env = process.env) {
  return parseEnvBoolean(env?.PRAESIDIUM_PRODUCTION, 'PRAESIDIUM_PRODUCTION')
    || String(env?.NODE_ENV ?? '').trim().toLowerCase() === 'production';
}

export function resolveDeploymentMode({
  deploymentMode = null, requireExplicitDeploymentMode = false,
  env = process.env,
} = {}) {
  let requireExplicitEnv, strictDefaultEnv;
  try {
    requireExplicitEnv = parseEnvBoolean(
      env.PRAESIDIUM_REQUIRE_EXPLICIT_DEPLOYMENT_MODE,
      'PRAESIDIUM_REQUIRE_EXPLICIT_DEPLOYMENT_MODE');
    strictDefaultEnv = parseEnvBoolean(
      env.PRAESIDIUM_STRICT_DEFAULT, 'PRAESIDIUM_STRICT_DEFAULT');
  } catch (e) {
    return { ok: false, reason: 'MALFORMED_ENV_BOOLEAN', mode: null,
      multiOperator: false, source: 'env', detail: e.message };
  }
  const explicitRaw = deploymentMode ?? env.PRAESIDIUM_DEPLOYMENT_MODE ?? null;
  const explicit = typeof explicitRaw === 'string'
    ? explicitRaw.trim().toLowerCase() : explicitRaw;
  if (explicit != null && !DEPLOYMENT_MODES.includes(explicit))
    return { ok: false, reason: 'UNKNOWN_DEPLOYMENT_MODE', mode: null,
      multiOperator: false, source: 'explicit' };
  if (explicit != null)
    return { ok: true, mode: explicit,
      multiOperator: explicit !== 'single-operator', source: 'explicit' };
  if (requireExplicitDeploymentMode || requireExplicitEnv)
    return { ok: false, reason: 'DEPLOYMENT_MODE_NOT_CONFIGURED',
      mode: null, multiOperator: false, source: 'none' };
  if (strictDefaultEnv)
    return { ok: true, mode: 'strict', multiOperator: true,
      source: 'strict-default' };
  return { ok: true, mode: 'single-operator', multiOperator: false,
    source: 'permissive-default' };
}

/** Structured warnings for a permissive evaluation. Empty in
 *  multi-operator/strict mode with a signed policy. */
export function permissiveWarnings({ mode, source, signedPolicy }) {
  const warnings = [];
  if (mode === 'single-operator')
    warnings.push({
      code: 'SINGLE_OPERATOR_PERMISSIVE_MODE', severity: 'high',
      source,
      detail: 'Running in permissive single-operator mode: a plain '
        + 'unsigned policy is accepted and approval replay protection '
        + 'is optional. If more than one operator can influence '
        + 'policy or approvals, this is a WEAK configuration — set '
        + "deploymentMode:'multi-operator' (or 'strict'), "
        + 'PRAESIDIUM_DEPLOYMENT_MODE=multi-operator, or '
        + 'PRAESIDIUM_STRICT_DEFAULT=1.',
    });
  if (!signedPolicy)
    warnings.push({
      code: 'PLAIN_UNSIGNED_POLICY', severity: 'high', source,
      detail: 'Policy was supplied as a plain unsigned object; anyone '
        + 'who can edit the policy can change limits/approvals '
        + 'undetectably. Sign it (signPolicy) and pin '
        + 'trustedPolicySigners.',
    });
  return warnings;
}

/** Production fail-closed gate (26 Dec 2026): when a deployment
 *  declares itself production (PRAESIDIUM_PRODUCTION=1 or
 *  NODE_ENV=production), the permissive single-operator default is
 *  NOT an option — startup must refuse unless an explicit
 *  multi-operator/strict mode is configured. Outside production
 *  this is a no-op (local/demo keep the warned permissive default).
 *  Throws TypeError with a stable code; returns the resolved mode. */
export function assertProductionDeployment({
  deploymentMode = null, env = process.env,
} = {}) {
  const production = isProductionEnv(env);
  const resolved = resolveDeploymentMode({
    deploymentMode, requireExplicitDeploymentMode: production, env });
  if (!production) return { production: false, ...resolved };
  if (!resolved.ok || !resolved.multiOperator) {
    const e = new TypeError(
      'refusing production startup: deployment mode '
      + (resolved.ok ? `'${resolved.mode}'` : `unresolved (${resolved.reason})`)
      + ' is not multi-operator/strict. Set '
      + 'PRAESIDIUM_DEPLOYMENT_MODE=multi-operator (or strict) so '
      + 'signed policy + persistent approval replay are mandatory; '
      + 'a production deployment must never run the permissive '
      + 'single-operator configuration by omission.');
    e.code = 'PRODUCTION_DEPLOYMENT_MODE_REQUIRED';
    throw e;
  }
  return { production: true, ...resolved };
}

export function emitWarnings(warnings, onWarning) {
  if (typeof onWarning === 'function')
    for (const w of warnings) { try { onWarning(w); } catch {} }
  return warnings;
}
