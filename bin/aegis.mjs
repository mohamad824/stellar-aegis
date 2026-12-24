#!/usr/bin/env node
// Stellar Aegis — Secure Every Payment. Recover Every Failure.
import { preflight, closedLoop, TAGLINE } from '../src/aegis.mjs';
const [cmd, ...args] = process.argv.slice(2);
if (cmd === '--version') console.log('stellar-aegis 0.1.0');
else if (cmd === 'check') { const [destination, amount, asset] = args; const [code, issuer] = (asset||'XLM').split(':');
  console.log(JSON.stringify(await preflight({ destination, amount, assetCode: code, assetIssuer: issuer || '' }), null, 2)); }
else if (cmd === 'recover') console.log(JSON.stringify(await closedLoop(args[0]), null, 2));
else console.log(`Stellar Aegis — ${TAGLINE}\nUsage: aegis check <destination> <amount> [CODE:ISSUER] | aegis recover <txHash> | aegis demo`);
