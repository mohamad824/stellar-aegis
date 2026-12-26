// Final quality: one product identity (Praesidium), safe Aegis rename,
// one judge demo command + one full-validation command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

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
