#!/usr/bin/env node
// Market-validation evidence we can produce ourselves (26 Dec 2026)
// WITHOUT fabricating adoption: measured time-to-first-value of the
// operator demo, pilot-kit completeness, and an honest scoreboard
// whose external counts stay 0 until a real operator/reviewer acts.
// CI success is not adoption evidence and is not counted here.
import { existsSync, readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

export const PILOT_KIT_FILES = [
  'docs/PILOT-KIT.md', 'docs/PILOT-ONBOARDING.md',
  'docs/PILOT-RECRUITMENT.md', 'docs/WTP-VALIDATION.md',
  'docs/PILOT-EVALUATION-PLAN.md', 'start.html', 'dashboard.html',
  'compare.html', 'scripts/wtp-analyze.mjs',
  'scripts/self-service-pilot.mjs',
];

export async function measureTimeToFirstValue() {
  const t0 = performance.now();
  const { runDemo } = await import('../src/demo.mjs');
  const lines = [];
  const result = await runDemo({ log: l => lines.push(l) });
  return {
    ms: Math.round(performance.now() - t0),
    demoCompleted: result != null,
    label: 'OPERATOR-RUN SIMULATION — measures onboarding friction of our own demo, not operator adoption',
  };
}

export function pilotKitStatus(root = '.') {
  return PILOT_KIT_FILES.map(f => ({ file: f, present: existsSync(`${root}/${f}`) }));
}

export async function marketScoreboard(root = '.') {
  const kit = pilotKitStatus(root);
  const ttfv = await measureTimeToFirstValue();
  return {
    generatedAt: new Date().toISOString(),
    validation: 'operator-run',
    externalEvidence: {
      pilotOperators: 0,
      independentReviewers: 0,
      securityAudits: 0,
      willingnessToPay: 'NOT_MEASURED',
      payingCustomers: 0,
      outreachReplies: 0,
    },
    selfProducedEvidence: {
      timeToFirstValueDemo: ttfv,
      pilotKitComplete: kit.every(k => k.present),
      pilotKit: kit,
      wtpInstrumentReady: existsSync(`${root}/docs/WTP-VALIDATION.md`),
      selfServicePilotReady: existsSync(`${root}/scripts/self-service-pilot.mjs`),
    },
    honestLimit: 'Pilot 0, independent reviewer 0, no security audit, '
      + 'willingness-to-pay not measured, not production-ready. '
      + 'Self-produced readiness/TTFV evidence does not substitute '
      + 'for adoption; the next evidence step requires a real '
      + 'operator running the pilot kit and publishing the result.',
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const board = await marketScoreboard();
  console.log(JSON.stringify(board, null, 2));
  if (!board.selfProducedEvidence.pilotKitComplete
      || !board.selfProducedEvidence.timeToFirstValueDemo.demoCompleted)
    process.exit(1);
}
