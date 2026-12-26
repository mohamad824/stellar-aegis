#!/usr/bin/env bash
# One-command reproduction for the independent-validation package.
#
#   git clone https://github.com/mohamad824/stellar-praesidium
#   cd stellar-praesidium/independent-validation && ./reproduce.sh
#
# Requirements: python3 (>=3.9), standard library only. No npm install,
# no network, no main-implementation code is imported or executed.
# Writes reports/test-results.json, reports/verification-results.json
# and reports/environment.json; exit 0 only if every check passes.
# Judge entry from repo root: ./verify.sh (same run). No secret,
# no account, no personal configuration is required; without an
# issuer key the report seal is ephemeral and labelled as such.
# Optional: ./reproduce.sh --full also runs the main JS suite
# (npm ci && npm run judge:path && npm test) when node/npm exist.
# Fresh-seed run (any seed string; recorded verbatim in the reports):
#   RIVF_SEED=<your-own-seed> ./verify.sh        # from repo root
# Raw results: reports/test-results.json (adversarial per-suite output
# + blindCases.raw per-check JSON) and reports/rivf-report.json
# (signed). Publish seed + commit + those files; author-run results
# are operator-run, never independent validation.
set -u
cd "$(dirname "$0")"
FULL=0
[ "${1:-}" = "--full" ] && FULL=1
mkdir -p reports
python3 - "$FULL" <<'PY'
import importlib, json, os, platform, subprocess, sys, time
from pathlib import Path

full = sys.argv[1] == "1"
root = Path.cwd()
sys.path.insert(0, str(root / "verifier"))
formats = importlib.import_module("independent-verifier.formats")
NOW = 1_798_117_321_323  # fixture issuance time; fixtures are dated

def git(*args):
    try:
        return subprocess.run(["git", *args], capture_output=True,
                              text=True, timeout=10).stdout.strip() or None
    except Exception:
        return None

def tool_version(cmd):
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
        return (out.stdout or out.stderr).strip().splitlines()[0] if (out.stdout or out.stderr).strip() else None
    except Exception:
        return None

environment = {
    "compilers": {name: tool_version(cmd) for name, cmd in {
        "python3": ["python3", "--version"], "rustc": ["rustc", "--version"],
        "cargo": ["cargo", "--version"], "node": ["node", "--version"],
        "npm": ["npm", "--version"], "cc": ["cc", "--version"]}.items()},
    "os": {"system": platform.system(), "release": platform.release(),
           "machine": platform.machine()},
    "dependencies": "python3 standard library only (verifier+adversarial+blind); "
                    "no pip packages, no npm packages imported",
    "config": {"seed": os.environ.get("RIVF_SEED", "20261225"), "full": full},
    "python": platform.python_version(),
    "platform": platform.platform(),
    "commit": git("rev-parse", "HEAD"),
    "branch": git("rev-parse", "--abbrev-ref", "HEAD"),
    "remote": git("remote", "get-url", "origin"),
    "ranAtUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "validation": "operator-run until an outside reviewer publishes "
                  "their own run; this script is the package they run",
    "networkUsed": False,
    "mainImplementationImported": False,
}

# --- verification of shipped fixtures (cross-language evidence) ---
bundle = json.loads((root / "fixtures/sample-evidence-bundle.json")
                    .read_text(encoding="utf-8"))
bundle_verdict = formats.verify_bundle(
    bundle, NOW, expected_head=bundle["headDigest"],
    expected_count=bundle["receiptCount"], expected_network="testnet")
cert_doc = json.loads((root / "fixtures/sample-certificate.json")
                      .read_text(encoding="utf-8"))
cert_verdict = formats.verify_certificate(
    cert_doc["certificate"], cert_doc["trustedIssuers"], NOW)
recovery_doc = json.loads((root / "fixtures/recovery-evidence.json")
                          .read_text(encoding="utf-8"))
recovery_verdict = formats.verify_recovery_evidence(recovery_doc, NOW)
verification = {
    "bundle": bundle_verdict,
    "certificate": cert_verdict,
    "recoveryEvidence": recovery_verdict,
    "ok": bundle_verdict["ok"] and cert_verdict["result"] == "VERIFIED"
          and recovery_verdict["ok"],
    "disclaimer": formats.DISCLAIMER,
}
print("Stellar Praesidium — independent verification (judge run)")
print(f"commit: {environment['commit']}")
print("No secret/account/config needed. PASS = check held; "
      "FAIL = attack accepted or evidence rejected.")
print(f"[{'PASS' if bundle_verdict['ok'] else 'FAIL'}] evidence bundle: "
      f"{bundle_verdict['status']}")
print(f"[{'PASS' if cert_verdict['result'] == 'VERIFIED' else 'FAIL'}] "
      f"signed certificate: {cert_verdict['result']}")
print(f"[{'PASS' if recovery_verdict['ok'] else 'FAIL'}] recovery/failover "
      f"evidence: {recovery_verdict['status']} "
      f"(duplicateSettlement={recovery_verdict['duplicateSettlement']}, "
      "acked writes present, stale leader fenced)")
print("adversarial suites:")

# --- adversarial suite ---
tests = sorted((root / "adversarial").glob("*.test.py"))
results = []
for test in tests:
    proc = subprocess.run([sys.executable, test.name],
                          cwd=root / "adversarial",
                          capture_output=True, text=True, timeout=120)
    summary = proc.stdout.strip().splitlines()[-1] if proc.stdout.strip() else ""
    results.append({"test": test.name, "exitCode": proc.returncode,
                    "summary": summary, "output": proc.stdout.strip()})
    print(proc.stdout.strip())

# --- optional full main-suite run ---
full_result = None
if full:
    proc = subprocess.run(
        "npm ci && npm run judge:path && npm test",
        shell=True, cwd=root.parent, capture_output=True, text=True,
        timeout=1800)
    full_result = {"command": "npm ci && npm run judge:path && npm test",
                   "exitCode": proc.returncode,
                   "tail": "\n".join(proc.stdout.strip().splitlines()[-5:])}

blind = subprocess.run([sys.executable, str(root / "blind/blind_cases.py")],
                       capture_output=True, text=True, timeout=300,
                       env={**os.environ})
blind_lines = blind.stdout.strip().splitlines()
print(blind_lines[-2] if len(blind_lines) >= 2
      else f"blind: FAILED ({(blind.stderr or '').strip().splitlines()[-1] if (blind.stderr or '').strip() else 'no output'})")
try:
    blind_raw = json.loads(blind_lines[-1]) if blind_lines else None
except Exception:
    blind_raw = None
blind_result = {"exitCode": blind.returncode,
                "summary": blind_lines[-2] if len(blind_lines) >= 2 else "",
                # Raw blind result: reviewer's exact seed string,
                # derived numeric seed, per-check outcomes, and the
                # unedited stdout -- not just the summary line.
                "raw": blind_raw,
                "output": blind.stdout.strip()}

test_results = {
    "adversarial": results,
    "adversarialPassed": sum(1 for r in results if r["exitCode"] == 0),
    "adversarialTotal": len(results),
    "fullMainSuite": full_result, "blindCases": blind_result,
    "ok": all(r["exitCode"] == 0 for r in results)
          and blind_result["exitCode"] == 0
          and blind_raw is not None
          and blind_raw.get("passed") == blind_raw.get("total")
          and (full_result is None or full_result["exitCode"] == 0),
}
# Seal with Ed25519: issuer key from env if provided, else an
# ephemeral key for this run (seed discarded; pin the printed public
# key out-of-band -- an ephemeral seal proves non-alteration only).
sys.path.insert(0, str(root / "tools"))
import report_signer, secrets
_seed_hex = os.environ.get("PRAESIDIUM_REPORT_SEED_HEX")
_local_seed = Path.home() / ".config/stellar-praesidium/report-issuer-seed.hex"
if not _seed_hex and _local_seed.exists():
    # Stable operator identity: private key lives OUTSIDE the repo
    # (mode 600); only the public key is published/pinned in
    # trusted-issuers.json. Judges never need this file.
    _seed_hex = _local_seed.read_text(encoding="utf-8").strip()
_seed = bytes.fromhex(_seed_hex) if _seed_hex else secrets.token_bytes(32)
_issuer = os.environ.get(
    "PRAESIDIUM_REPORT_ISSUER_ID",
    "praesidium-operator-2026" if _seed_hex else "ephemeral-operator-run")
_pub = report_signer.public_key_hex(_seed)
rivf_report = formats.seal_report({
    "kind": "stellar-praesidium/rivf-report/v1",
    "commit": environment["commit"], "ranAtUtc": environment["ranAtUtc"],
    "generatedAtMs": int(time.time() * 1000),
    "environment": environment,
    "results": {"verification": verification, "tests": test_results},
    "validation": "operator-run; NOT independent until an outside reviewer "
                  "publishes their own run (see public challenge issue)",
    "disclaimer": formats.DISCLAIMER},
    issuer_id=_issuer, public_key_hex=_pub,
    sign_fn=lambda m: report_signer.sign(_seed, m))
print(f"report issuer: {_issuer} publicKeyHex: {_pub} "
      "(pin out-of-band to verify reports/rivf-report.json)")
for name, doc in (("rivf-report.json", rivf_report),
                  ("environment.json", environment),
                  ("verification-results.json", verification),
                  ("test-results.json", test_results)):
    (root / "reports" / name).write_text(
        json.dumps(doc, indent=2) + "\n", encoding="utf-8")

ok = verification["ok"] and test_results["ok"]
print()
print("=== SUMMARY ===")
for label, passed in (
        ("evidence bundle", bundle_verdict["ok"]),
        ("signed certificate", cert_verdict["result"] == "VERIFIED"),
        ("recovery/failover evidence", recovery_verdict["ok"]),
        (f"adversarial {test_results['adversarialPassed']}/"
         f"{test_results['adversarialTotal']} suites",
         test_results["adversarialPassed"] == test_results["adversarialTotal"]),
        (f"blind seed cases ({blind_result['summary']})",
         blind_result["exitCode"] == 0)):
    print(f"[{'PASS' if passed else 'FAIL'}] {label}")
print(f"commit: {environment['commit']}")
print("reports: reports/rivf-report.json (signed JSON), "
      "reports/test-results.json, reports/verification-results.json, "
      "reports/environment.json")
print("verify the signed report against the pinned stable issuer:")
print("  python3 verifier/independent-verifier/cli.py report "
      "reports/rivf-report.json --trusted-issuers trusted-issuers.json")
print("signature = integrity/origin relative to the pinned key, "
      "NOT truth of claims; this rerun is how claims are checked.")
print("RESULT:", "PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
PY
