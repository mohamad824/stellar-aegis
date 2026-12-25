#!/usr/bin/env node
// Stellar Praesidium MCP server (stdio JSON-RPC, newline-delimited).
// Decision/read tools only: no signing, no submission, no keys.
import { createInterface } from 'node:readline';
import { handleMcpRequest } from '../src/integrations.mjs';
const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  let req; try { req = JSON.parse(line); } catch { return; }
  if (req.id === undefined && String(req.method || '').startsWith('notifications/')) return;
  process.stdout.write(JSON.stringify(handleMcpRequest(req)) + '\n');
});
