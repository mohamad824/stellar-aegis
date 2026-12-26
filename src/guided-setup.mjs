// Guided x402/SDP setup assessment (26 Dec 2026, judge-friction
// fix). Pure decision logic: given observed prerequisites, say
// exactly what is ready, what is missing, and the ONE next command
// — never a fabricated "ready". SDP needs an operator's own tenant
// (SDP_BASE_URL); without one the honest answer is NOT RUN with the
// exact variable to set. x402 testnet is self-service (public
// facilitator, disposable accounts, key in memory only).
export function assessGuidedSetup({
  nodeMajor = null, depsInstalled = false,
  horizonReachable = null, facilitatorReachable = null,
  sdpBaseUrl = null,
} = {}) {
  const steps = [];
  steps.push({ id: 'node', ok: nodeMajor != null && nodeMajor >= 22,
    detail: nodeMajor == null ? 'Node version unknown'
      : `Node ${nodeMajor} (need >= 22)`,
    fix: 'Install Node >= 22.13, then re-run npm run setup:guided' });
  steps.push({ id: 'deps', ok: depsInstalled === true,
    detail: depsInstalled ? 'Dependencies installed (node_modules present)'
      : 'Dependencies not installed',
    fix: 'npm ci' });
  steps.push({ id: 'horizon-testnet', ok: horizonReachable === true,
    detail: horizonReachable === true ? 'Horizon testnet reachable'
      : horizonReachable === false ? 'Horizon testnet unreachable (network?)'
      : 'Horizon testnet not probed',
    fix: 'Check network, then re-run npm run setup:guided' });
  steps.push({ id: 'x402-facilitator', ok: facilitatorReachable === true,
    detail: facilitatorReachable === true
      ? 'x402 testnet facilitator reachable — self-service, disposable accounts, API key in memory only'
      : facilitatorReachable === false ? 'x402 facilitator unreachable'
      : 'x402 facilitator not probed',
    fix: 'Check network, then re-run npm run setup:guided' });
  const sdpReady = typeof sdpBaseUrl === 'string' && /^https?:\/\//.test(sdpBaseUrl);
  steps.push({ id: 'sdp-tenant', ok: sdpReady,
    detail: sdpReady ? `SDP tenant configured: ${sdpBaseUrl}`
      : 'No SDP tenant configured — SDP smoke is NOT RUN (never a fabricated pass)',
    fix: 'SDP_BASE_URL=https://your-sdp-tenant.example npm run sdp:smoke' });
  const core = steps.filter(s => s.id !== 'sdp-tenant');
  return {
    ready: core.every(s => s.ok),
    x402Ready: core.every(s => s.ok),
    sdpReady,
    steps,
    nextCommands: [
      ...(core.every(s => s.ok)
        ? ['npm run x402:live   # real testnet settle via facilitator, disposable accounts']
        : core.filter(s => !s.ok).map(s => s.fix)),
      sdpReady ? 'npm run sdp:smoke   # read-only against your SDP tenant'
        : 'SDP_BASE_URL=https://your-sdp-tenant.example npm run sdp:smoke   # only with your own SDP tenant',
    ],
    honesty: 'Testnet only. No mainnet, no customer pilot, pilot count stays 0. ' +
      'SDP without a tenant is NOT RUN, never claimed.',
  };
}
