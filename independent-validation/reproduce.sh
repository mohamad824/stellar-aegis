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
# Optional: ./reproduce.sh --full also runs the main JS suite
# (npm ci && npm run judge:path && npm test) when node/npm exist.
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
verification = {
    "bundle": bundle_verdict,
    "certificate": cert_verdict,
    "ok": bundle_verdict["ok"] and cert_verdict["result"] == "VERIFIED",
    "disclaimer": formats.DISCLAIMER,
}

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
print(blind.stdout.strip().splitlines()[-2] if blind.stdout.strip() else "blind: no output")
blind_result = {"exitCode": blind.returncode,
                "summary": blind.stdout.strip().splitlines()[-2] if blind.stdout.strip() else ""}

test_results = {
    "adversarial": results,
    "adversarialPassed": sum(1 for r in results if r["exitCode"] == 0),
    "adversarialTotal": len(results),
    "fullMainSuite": full_result, "blindCases": blind_result,
    "ok": all(r["exitCode"] == 0 for r in results)
          and blind_result["exitCode"] == 0
          and (full_result is None or full_result["exitCode"] == 0),
}
# Seal with Ed25519: issuer key from env if provided, else an
# ephemeral key for this run (seed discarded; pin the printed public
# key out-of-band -- an ephemeral seal proves non-alteration only).
sys.path.insert(0, str(root / "tools"))
import report_signer, secrets
_seed_hex = os.environ.get("PRAESIDIUM_REPORT_SEED_HEX")
_seed = bytes.fromhex(_seed_hex) if _seed_hex else secrets.token_bytes(32)
_issuer = os.environ.get("PRAESIDIUM_REPORT_ISSUER_ID",
                         "operator" if _seed_hex else "ephemeral-operator-run")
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

print(f"bundle: {bundle_verdict['status']}  "
      f"certificate: {cert_verdict['result']}  "
      f"adversarial: {test_results['adversarialPassed']}/"
      f"{test_results['adversarialTotal']} suites PASS")
print("reports written to reports/{rivf-report,test-results,"
      "verification-results,environment}.json")
ok = verification["ok"] and test_results["ok"]
print("RESULT:", "PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
PY
