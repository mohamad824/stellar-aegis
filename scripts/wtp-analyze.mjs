#!/usr/bin/env node
// Willingness-to-pay analysis from REAL operator responses only.
// Input: JSON array file of responses collected with
// docs/WTP-VALIDATION.md instrument:
//   [{ operator, monthlyPayouts, vanWestendorp: {tooCheap, cheap,
//      expensive, tooExpensive}, gaborGranger: [{price, wouldBuy}],
//      paidPilotCommitment: bool }]
// With zero responses this prints NOT MEASURED and exits 2. It never
// invents a price point: every number below is computed from the file.
import { readFileSync } from 'node:fs';

export function analyzeWtp(responses) {
  if (!Array.isArray(responses) || responses.length === 0)
    return { status: 'NOT_MEASURED', responses: 0,
      detail: 'No real operator responses yet; willingness to pay is unproven.' };
  const vw = responses.map(r => r.vanWestendorp).filter(Boolean);
  const median = xs => { const s = [...xs].sort((a, b) => a - b);
    return s.length ? s[Math.floor(s.length / 2)] : null; };
  const prices = [...new Set(responses.flatMap(r =>
    (r.gaborGranger || []).map(g => g.price)))].sort((a, b) => a - b);
  const demand = prices.map(price => {
    const answers = responses.flatMap(r => (r.gaborGranger || [])
      .filter(g => g.price === price));
    return { price, asked: answers.length,
      wouldBuy: answers.filter(g => g.wouldBuy).length,
      share: answers.length
        ? answers.filter(g => g.wouldBuy).length / answers.length : null };
  });
  return {
    status: 'MEASURED_FROM_RESPONSES', responses: responses.length,
    vanWestendorpMedians: vw.length ? {
      tooCheap: median(vw.map(v => v.tooCheap)),
      cheap: median(vw.map(v => v.cheap)),
      expensive: median(vw.map(v => v.expensive)),
      tooExpensive: median(vw.map(v => v.tooExpensive)),
    } : null,
    gaborGrangerDemand: demand,
    paidPilotCommitments: responses.filter(r => r.paidPilotCommitment).length,
    caveat: 'Stated intent is not payment. WTP is proven only by a paid pilot or signed order.',
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  const responses = file ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const result = analyzeWtp(responses);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.status === 'NOT_MEASURED' ? 2 : 0);
}
