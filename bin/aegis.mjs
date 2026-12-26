#!/usr/bin/env node
// Deprecated compatibility shim: the product is Stellar Praesidium.
// Kept so historical commands/evidence references keep working;
// new usage is bin/praesidium.mjs (or the `praesidium` binary).
console.error('deprecated: aegis is a compatibility shim, not an active product identity; use praesidium instead');
import { spawnSync } from 'node:child_process';
const r = spawnSync(process.execPath, [new URL('./praesidium.mjs', import.meta.url).pathname, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 3);
