#!/usr/bin/env node
// Self-service pilot recovery check (NEW): bring your own transaction
// hash(es), get a CONFIRMED / FAILED / UNKNOWN / HOLD recovery report
// (JSON + Markdown) from read-only Horizon lookups. No custody, no
// keys, nothing signed or submitted. Running this is not a pilot:
// pilot count stays 0 until a real operator publishes a real payout
// gated by Praesidium before their own signer.
//
// Usage:
//   npm run pilot:self-service -- --network testnet --hash <64hex>
//   npm run pilot:self-service -- --network public --hash <64hex> \
//     --expected-destination G... --expected-amount 25 --expected-asset XLM
//   npm run pilot:self-service -- --network testnet \
//     --csv docs/examples/self-service-pilot-sample.csv \
//     --out self-service-pilot-report [--force]
//
// --network is REQUIRED and explicit (testnet|public): no silent
// default, because checking a hash on the wrong network reports a
// false NOT_FOUND. --out is a path prefix (a trailing .json/.md is
// stripped); both <out>.json and <out>.md are written and existing
// files are refused without --force. Exit 0 = report generated
// (UNKNOWN/HOLD entries are findings, not CLI failures), 2 = invalid
// input / refusal (bad hash, secret key, missing network, ...).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parsePilotCsv, runSelfServicePilot,
  formatSelfServicePilotMarkdown } from '../src/self-service-pilot.mjs';

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log('Usage: npm run pilot:self-service -- --network testnet|public '
    + '(--hash <64hex> [--expected-destination G...] '
    + '[--expected-amount N] [--expected-asset XLM|CODE:ISSUER] '
    + '| --csv <file>) [--out <prefix>] [--force]\n'
    + 'CSV columns: hash,expected_destination,expected_amount,expected_asset '
    + '(only hash required). Writes <out>.json + <out>.md.\n'
    + 'Read-only Horizon lookup: no keys, nothing signed/submitted. '
    + 'Pilot count: 0 — running this is not a pilot.');
  process.exit(0);
}

const values = (k) => {
  const out = [];
  argv.forEach((a, i) => { if (a === '--' + k) out.push(argv[i + 1] ?? null); });
  return out;
};
const arg = (k, d = null) => values(k)[0] ?? d;

try {
  const network = arg('network'); // explicit; validated, never defaulted
  const csvPath = arg('csv');
  const hashes = values('hash');
  if (csvPath && hashes.length)
    throw new Error('use either --hash or --csv, not both');
  let inputs;
  if (csvPath) {
    inputs = parsePilotCsv(readFileSync(csvPath, 'utf8'));
  } else if (hashes.length === 1) {
    inputs = [{
      hash: hashes[0],
      expected_destination: arg('expected-destination'),
      expected_amount: arg('expected-amount'),
      expected_asset: arg('expected-asset'),
    }];
  } else if (hashes.length > 1) {
    if (arg('expected-destination') || arg('expected-amount')
        || arg('expected-asset'))
      throw new Error('--expected-* applies to a single --hash; '
        + 'use --csv for per-hash expectations');
    inputs = hashes.map(hash => ({ hash }));
  } else {
    throw new Error('supply --hash <64hex> or --csv <file> '
      + '(see docs/examples/self-service-pilot-sample.csv)');
  }

  const outPrefix = (arg('out', 'self-service-pilot-report'))
    .replace(/\.(json|md|markdown)$/i, '');
  const jsonPath = `${outPrefix}.json`;
  const mdPath = `${outPrefix}.md`;
  if (!argv.includes('--force') && (existsSync(jsonPath) || existsSync(mdPath)))
    throw new Error(`refusing to overwrite ${jsonPath} / ${mdPath} `
      + 'without --force');

  const report = await runSelfServicePilot({ inputs, network });
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n');
  writeFileSync(mdPath, formatSelfServicePilotMarkdown(report));
  const s = report.summary;
  console.log(`Self-service pilot recovery check (${report.network}, `
    + `read-only): ${s.total} checked — ${s.CONFIRMED} CONFIRMED, `
    + `${s.FAILED} FAILED, ${s.UNKNOWN} UNKNOWN, ${s.HOLD} HOLD.`);
  for (const e of report.entries)
    console.log(`  ${e.status.padEnd(9)} ${e.hash} ${e.outcome} -> ${e.decision}`);
  console.log(`Report: ${jsonPath} + ${mdPath}`);
  console.log('Pilot 0: running this check is not a pilot; nothing was '
    + 'signed or submitted.');
} catch (e) {
  console.error(`self-service pilot refused: ${e.message}`);
  process.exit(2);
}
