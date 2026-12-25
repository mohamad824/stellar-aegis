# Go / Python Evaluation — Stellar Praesidium (25 Dec 2026, base `f63df66`)

<!-- docs-consistency: v1
status: historical
commit: f63df66
timestamp: 2026-12-25
reproduction: evaluation recorded in body; no run to reproduce
result: decision: Python yes (read-only verification tooling only), Go no without measured reason
validation: operator-run
historical-reason: dated report (2026-12-25); kept as evidence, superseded by later reports where applicable
-->

Question: should Praesidium add Go and/or Python implementations?
Decision: **Python yes, as read-only verification tooling only
(`tools/verify_evidence.py`). Go no — not without a measured reason.**
Pilot 0 and reviewer 0 frame everything below: language sprawl is a
cost paid by a team that has not yet bought its first user.

## Go: not added, and why

- **No benchmarked advantage.** We have not benchmarked a Go
  implementation against the Rust kernel or JS layer, so any claim
  that Go would be faster/safer/cheaper here would be invented. The
  measured local costs (docs/BENCHMARKS-ELITE.md,
  docs/BENCHMARKS-TOP5.md) show decision logic is microseconds; the
  bottleneck in any real deployment is Horizon/network/signing UX,
  which a language swap does not move.
- **Parity burden triples.** Decision rules already exist twice
  (Rust authoritative + JS mirror) held together by 2,000 parity
  vectors and a CI differential job. A third implementation must
  join that regime or silently diverge — divergence in a payment
  gate is a safety bug, not a style issue.
- **No demand signal.** No pilot, integrator, or reviewer has asked
  for Go. Adding it would be building for an imagined adopter while
  the real blockers (pilot, independent reproduction, signed
  certificates) wait.
- **What Go genuinely offers** — single-binary distribution, strong
  concurrency ergonomics, a large infra-operator audience — is real
  but generic. None of it addresses a measured Praesidium limitation
  today: distribution is npm + cargo, concurrency correctness is
  already anchored in PostgreSQL, and operators integrate via
  SDK/REST/MCP, not by recompiling the kernel.

Revisit Go when at least one holds: (a) a pilot/integrator requires
it, (b) a benchmark on identical workloads shows a material advantage
over Rust/JS for a bottleneck we actually have, or (c) a
single-binary verifier/daemon becomes a product requirement. If
revisited, it enters through the parity-vector regime first, not as a
rewrite.

## Python: tooling only, deliberately

`tools/verify_evidence.py` is a stdlib-only, read-only verifier for
evidence bundles and chain exports, tested against
`docs/sample-evidence-bundle.json` (`tools/test_verify_evidence.py`).

- **Why Python at all:** auditors and operators who will not install
  Node or Rust can still check evidence with a stock Python 3. A
  verifier that only runs inside the vendor's stack is weaker
  evidence; a third, independent reimplementation of the digest
  rules is itself a cross-check of the canonicalization spec (it
  caught no discrepancy — JS, Rust and Python agree on the sample).
- **Why tooling only:** Python is not in the decision path. It does
  not inspect XDR, evaluate the firewall, reserve, sign, or submit.
  Keeping it read-only bounds the parity burden to digest rules,
  which are stable and vector-testable, instead of every evolving
  decision rule.
- **Limits, stated:** canonical-JSON float formatting can differ
  from JS for non-integer chain payloads (payloads here are
  int/string/bool); freshness classification mirrors the JS verifier
  (EXPIRED is distinct from INVALID); like every Praesidium verifier it
  proves integrity, not payment — ledger hashes must be checked on
  Horizon/explorer, and a rewritten bundle needs an anchored head.

## Summary

Two decision implementations (Rust + JS) are already the maximum
this project can keep honest. Python earns its place by widening who
can verify, at read-only scope. Go earns nothing measurable today
and would tax the exact discipline — parity — that makes the current
claims credible. Revisit on evidence, not fashion.
