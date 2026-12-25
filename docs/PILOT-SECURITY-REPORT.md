# Pilot security report — operator-led test (pilot 0)

<!-- docs-consistency: v1
status: current
commit: c7d876a
timestamp: 2026-12-25T10:07:09.596Z
reproduction: node scripts/pilot-validation.mjs && node scripts/verify-pilot-evidence.mjs
result: bypass attempts blocked; pilot 0; pilot 0
validation: operator-run
-->

Boundaries verified this run: Praesidium never held signing keys (unsigned
XDR handoff; disposable operator signer signed); duplicate protection under
16 concurrent reserves (1 winner); UNKNOWN never blindly reissued; tampered
receipt INVALID; stale evidence UNVERIFIED; testnet only.

## Authorization-gate bypass attempts
| Attempt | Result | Outcome |
|---|---|---|
| issue authorization without approvals (policy DENY) | policy_not_allow | BLOCKED |
| self-approval / unbound approval | DENY (policy.approvalBinding, policy.requiredApprovals) | BLOCKED |
| consume authorization for tampered amount (3000 vs 30) | binding_mismatch | BLOCKED |
| consume authorization after expiry | expired | BLOCKED |
| mainnet instruction under testnet policy | DENY | BLOCKED |

## Unresolved risks
- Freighter physical-wallet path untested; SDP/x402/MPP mapping-only.
- Authorization registry single-host; multi-host signer governance unproven.
- No external reviewer, no customer pilot, not production-ready.
