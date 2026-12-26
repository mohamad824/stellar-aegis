#!/usr/bin/env node
// Deprecated compatibility shim: the product is Stellar Praesidium.
// Kept so historical commands/evidence references keep working;
// new usage is bin/praesidium-independent-verify.mjs (or the `praesidium` binary).
console.error('deprecated: aegis-independent-verify is a compatibility shim, not an active product identity; use praesidium-independent-verify instead');
import { spawnSync } from 'node:child_process';
const r = spawnSync(process.execPath, [new URL('./praesidium-independent-verify.mjs', import.meta.url).pathname, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 3);
