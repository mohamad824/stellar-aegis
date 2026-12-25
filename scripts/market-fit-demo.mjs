#!/usr/bin/env node
// 500-recipient market-fit demo (SIMULATED, deterministic, offline).
// Real testnet counterpart: npm run operator:100 / live.html.
import { createHash } from 'node:crypto';
import * as S from '@stellar/stellar-sdk';
import { buildMarketFitDemo, formatMarketFitDemo } from '../src/market-fit.mjs';

const key = (label) => S.Keypair.fromRawEd25519Seed(
  createHash('sha256').update(label).digest()).publicKey();
const destinations = Array.from({ length: 500 }, (_, i) => key(`praesidium-market-fit-recipient-${i + 1}`));
const issuer = key('praesidium-market-fit-usdc-issuer');
const demo = buildMarketFitDemo({ destinations, issuer });
console.log(formatMarketFitDemo(demo));
if (process.argv.includes('--json')) console.log(JSON.stringify(demo, null, 2));
