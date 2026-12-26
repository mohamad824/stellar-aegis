// Final quality: one product identity (Praesidium), safe Aegis rename,
// one judge demo command + one full-validation command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('primary binary is praesidium; aegis is only a deprecated shim', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.bin.praesidium, 'bin/praesidium.mjs');
  assert.equal(pkg.bin.aegis, 'bin/aegis.mjs'); // compat alias, shim only
  assert.match(read('bin/aegis.mjs'), /Deprecated compatibility shim/);
  const help = execFileSync(process.execPath, ['bin/praesidium.mjs'], { encoding: 'utf8' });
  assert.match(help, /Usage: praesidium check/);
  assert.doesNotMatch(help, /aegis (recover|demo|rest|benchmark|verify)/);
  const shimVersion = execFileSync(process.execPath, ['bin/aegis.mjs', '--version'], { encoding: 'utf8' });
  assert.match(shimVersion, /stellar-praesidium/);
});

test('one judge demo command and one full-validation command', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts['demo:60'], 'node scripts/judge-path.mjs');
  assert.match(pkg.scripts['validate:full'], /docs-consistency/);
  assert.match(pkg.scripts['validate:full'], /scripts\/validate\.mjs/);
  assert.match(read('README.md'), /npm run demo:60/);
  assert.match(read('README.md'), /npm run validate:full/);
});

test('judge surfaces carry no active Aegis branding; timeout story first', () => {
  for (const f of ['README.md', 'index.html', 'start.html', 'dashboard.html', 'judge.html', 'compare.html']) {
    assert.doesNotMatch(read(f), /aegis/i, `${f} must not carry active Aegis branding`);
  }
  const sentence = 'A marketplace pays hundreds of sellers. One network timeout creates uncertainty: was the seller paid or not?';
  assert.ok(read('index.html').includes(sentence));
  assert.ok(read('README.md').includes(sentence));
});

test('aegis alias explained as deprecated shim, never active identity', () => {
  for (const f of ['QUICKSTART.md', 'docs/TECHNICAL-REFERENCE.md']) {
    assert.match(read(f), /deprecated compatibility shim/, f);
    assert.match(read(f), /not an[\s>]+active product[\s>]+identity/, f);
  }
  const r = spawnSync(process.execPath, ['bin/aegis.mjs', '--version'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /stellar-praesidium/);
  assert.match(r.stderr, /deprecated: aegis is a compatibility shim, not an active product identity; use praesidium/);
  // Current docs must teach the praesidium commands, not the shim.
  for (const f of ['docs/BENCHMARKS.md', 'docs/VALIDATION.md', 'docs/DEMO-INSTRUCTIONS.md',
    'docs/INTERFACES.md', 'docs/examples/README.md', 'docs/DEMO-SCRIPT.md',
    'docs/INDEPENDENT-VALIDATION.md', 'docs/JUDGE-BRIEFING.md', 'docs/MODULE-MAP.md',
    'docs/TECHNICAL-REFERENCE.md']) {
    const taught = read(f).split('\n')
      .filter((l) => !/deprecated|alias|shim/i.test(l)).join('\n');
    assert.doesNotMatch(taught, /bin\/aegis/, `${f} must not teach shim commands`);
  }
});

test('one product identity: CLAIMS headline and feature inventory pillars', () => {
  const claims = read('CLAIMS.md');
  assert.doesNotMatch(claims, /GateCheck \+ SettleBack =/);
  assert.match(claims, /One product: Stellar Praesidium — PROTECT → RECOVER → VERIFY/);
  assert.match(claims, /Provenance note: GateCheck and SettleBack are historical/);
  const inv = read('docs/FEATURE-INVENTORY.md');
  for (const cap of ['Payment Policy Engine', 'Cross-System Idempotency', 'Execution Authorization',
    'UNKNOWN Recovery', 'Ledger Reconciliation', 'Verifiable Receipt']) {
    assert.ok(inv.includes(cap), cap);
  }
  assert.match(inv, /\| Payment Policy Engine \(validation is Protect's first step\) \| PROTECT \|/);
  assert.match(inv, /\| UNKNOWN Recovery \| RECOVER \|/);
  assert.match(inv, /\| Verifiable Receipt \| VERIFY \|/);
  assert.match(inv, /SUPPORTING \/ INTERNAL \(not product identity\)/);
  assert.doesNotMatch(inv, /VALIDATE → PROTECT/);
});
