import fs from 'node:fs';
const src = fs.readFileSync(new URL('../amazon-vine-price-display.user.js', import.meta.url), 'utf8');
// Extract the pure helpers by name (no DOM/browser APIs in them).
function extractFn(name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error('missing ' + name);
  let depth = 0, i = src.indexOf('{', start);
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(start, j + 1);
  }
  throw new Error('unterminated ' + name);
}
const GOLD_TARGETS = { minOrders: 80, minReviewRate: 90, requiredInsightfulness: 'Excellent' };
const INSIGHTFULNESS_ORDER = ['Needs Improvement', 'Fair', 'Good', 'Excellent'];
const parseAccountDate = eval('(function(){ return ' + extractFn('parseAccountDate') + '; })()');
const parseAccountPeriod = eval('(function(){ return ' + extractFn('parseAccountPeriod') + '; })()');
const extractGoldAccountFromDoc = eval('(function(){ return ' + extractFn('extractGoldAccountFromDoc') + '; })()');
const countOrdersInPeriod = eval('(function(){ return ' + extractFn('countOrdersInPeriod') + '; })()');
const goldStatusVerdict = eval('(function(){ return ' + extractFn('goldStatusVerdict') + '; })()');

let pass = 0, fail = 0;
const check = (label, cond, extra='') => { if (cond) { pass++; console.log('PASS', label, extra); } else { fail++; console.log('FAIL', label, extra); } };

// Screenshot-faithful Account page text (period Dec 19, 2026 - Jun 18, 2027, 180 days left)
const accountText = [
  'Vine Items Reviews Orders Account Resources',
  'You have begun a new evaluation period which runs from Dec 19, 2026 to Jun 18, 2027. Refresh your knowledge about creating great Vine reviews.',
  'Evaluation period Dec 19, 2026 - Jun 18, 2027 (180 days remaining)',
  'My Vine status Gold',
  'Gold status perks: Order up to 8 items per day Order items up to any amount',
  'Vine Voice since: Jun 25, 2025',
  'Total Reviews 186 Order at least 80 items per evaluation period to maintain your Gold status.',
  'Review-to-order ratio 99% Maintain a review rate of 90% over an evaluation period for Gold status.',
  'Review insightfulness score Excellent Maintain an insightfulness score of Excellent over an evaluation period. What makes an excellent review?',
  'Reviews with media 0.0% Customers find reviews with media (photos and/or videos) are more helpful when making purchasing decisions.',
].join('\n');
const doc = { body: { innerText: accountText, textContent: accountText } };
const snap = extractGoldAccountFromDoc(doc);
console.log(JSON.stringify(snap, null, 1));
check('tier Gold', snap.tier === 'Gold');
check('totalReviews 186', snap.totalReviews === 186);
check('reviewRate 99', snap.reviewRate === 99);
check('insightfulness Excellent', snap.insightfulness === 'Excellent');
check('mediaPct 0', snap.mediaPct === 0);
check('daysRemaining 180', snap.daysRemaining === 180);
check('period start 2026-12-19', snap.periodStart.startsWith('2026-12-19'), snap.periodStart);
check('period end 2027-06-18', snap.periodEnd.startsWith('2027-06-18'), snap.periodEnd);
check('voiceSince', /Jun 25, 2025/.test(snap.voiceSince || ''), snap.voiceSince);

// Orders-in-period counting: 3 stamps inside, 2 outside (exclusive end = Jun 19, 2027)
const startIso = new Date(2026, 11, 19).toISOString();
const endExIso = new Date(2027, 5, 19).toISOString();
const stamps = [
  new Date(2025, 0, 1).getTime(),          // before period
  new Date(2026, 11, 20).getTime(),        // in
  new Date(2027, 0, 15).getTime(),         // in
  new Date(2027, 5, 18, 23, 59).getTime(), // in (last day)
  new Date(2027, 5, 19).getTime(),         // boundary = excluded
  new Date(2027, 6, 1).getTime(),          // after
];
const n = countOrdersInPeriod(stamps, startIso, endExIso);
check('orders in period = 3', n === 3, 'got ' + n);

// Verdicts
const good = goldStatusVerdict({ ordersThisPeriod: 85, reviewRate: 99, insightfulness: 'Excellent' });
check('onTrack true', good.onTrack === true && !good.atRisk);
const riskRate = goldStatusVerdict({ ordersThisPeriod: 85, reviewRate: 87, insightfulness: 'Excellent' });
check('atRisk on 87%', riskRate.atRisk === true && riskRate.onTrack === false);
const riskOrders = goldStatusVerdict({ ordersThisPeriod: 40, reviewRate: 99, insightfulness: 'Excellent' });
check('atRisk on 40 orders', riskOrders.atRisk === true);
const riskInsight = goldStatusVerdict({ ordersThisPeriod: 85, reviewRate: 99, insightfulness: 'Good' });
check('atRisk on Good insightfulness', riskInsight.atRisk === true);
const unknown = goldStatusVerdict({ reviewRate: 99 });
check('unknown orders -> not onTrack, not atRisk', unknown.onTrack === false && unknown.atRisk === false && unknown.checks[0].ok === null);
check('null snapshot -> null verdict', goldStatusVerdict(null) === null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
