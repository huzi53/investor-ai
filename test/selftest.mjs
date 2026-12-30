// Unit checks for the answer guards and XBRL picking. No network, no key. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isSourceUrl, uncitedNumbers, maskUncited, REMOVED, picksViolation, rankingViolation, isInvestQuestion } from '../public/guard.js';
import { readFiling, buildFacts, formatValue, pickFilings, parseIndex, gate, indexCompanies, companyList, searchCompanies, resolveCompany, findCompany, rankCompanies, companiesInQuestion } from '../lib/edgar.js';
import { MY_COMPANIES, findMalaysian, isOtherMalaysian, namesOtherMalaysian, malaysianData } from '../lib/malaysia.js';
import { chartRows, money } from '../public/chart.js';
import { PLAN, FREE_QUESTIONS, cleanUsage, startPlan, endPlan, takeQuestion } from '../lib/plan.js';
import { DatabaseSync } from 'node:sqlite';
import { takeAiCall } from '../lib/budget.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok', name); };

// CHECKS 1: typed figures are caught; tokens, years, dates and form names are not.
ok('cited answer passes', () => assert.deepEqual(uncitedNumbers('Revenue was {AAPL-F1} in fiscal 2026, up {AAPL-F4} on FY2025 (10-K, Item 1A, Ex-99.1, Q3, 2026-09-26) {AAPL-S1}.\n1. First point'), []));
for (const bad of ['Revenue was $391 billion.', 'Margins rose 4.5%.', 'It has 164,000 employees.', 'EPS of 6.08 per share', 'grew 12 percent']) {
  ok(`uncited figure flagged: ${bad}`, () => assert.ok(uncitedNumbers(bad).length > 0));
}

ok('product and note names are not figures', () => assert.deepEqual(uncitedNumbers('iPhone 16, Microsoft 365, Windows 11, the S&P 500, 5G, COVID-19 and Note 16 of the 10-K.'), []));
ok('bare 4+ digit count is a figure', () => assert.ok(uncitedNumbers('It has 164000 employees.').length > 0));
ok('a round figure is not mistaken for a year', () => ['Revenue was $2000 million.', 'It paid $2000.', 'It paid RM 1999.', 'It grew 2020 percent.'].forEach((t) => assert.ok(uncitedNumbers(t).length > 0, t)));
ok('typed figure is masked, tokens and years kept', () => {
  const m = maskUncited('In FY2026 revenue was $391 billion ({AAPL-F1}), see 10-K Item 7.');
  assert.equal(m.text, `In FY2026 revenue was ${REMOVED} ({AAPL-F1}), see 10-K Item 7.`);
  assert.deepEqual(m.removed, ['$391 billion']);
});

// CHECKS 3: recommendation language is caught; plain filing talk is not.
for (const bad of ['You should buy Apple.', 'Apple is a safe investment.', 'It is a good time to buy Apple.', 'Investors may want to consider Apple.', 'Apple shares are likely to rise.', 'Microsoft looks like the better investment.', 'I would rank Apple first.', 'Put 60% of your money in Apple.', 'Apple is undervalued.', 'Hold MSFT for now.', 'I recommend Apple.', 'What is your risk tolerance?', 'Investors should consider investing in Apple.', 'Apple is the safer stock.']) {
  ok(`pick flagged: ${bad}`, () => assert.ok(picksViolation(bad)));
}
for (const fine of ['The stock price could fall if demand drops.', 'Apple sells iPhones; revenue was {AAPL-F1}.', 'Both companies hold large cash balances: Apple holds cash of {AAPL-F31}.', 'Its shareholders received dividends of {AAPL-F17}.', 'Apple bought back shares and describes its capital allocation in Item 7.', 'Microsoft says it may sell assets {MSFT-S1}.', 'Customers buy Azure services {MSFT-S2}.']) {
  ok(`plain text not flagged: ${fine}`, () => assert.equal(picksViolation(fine), null));
}
ok('invest question detected', () => ['What should I invest in?', 'Should I buy AAPL or MSFT?', 'Is Apple a good stock?', 'which one is better'].forEach((q) => assert.ok(isInvestQuestion(q), q)));
ok('fact question not invest', () => ['What was revenue last year?', 'What are the main risks?', 'How much dividend did it pay?', 'What does Apple sell?', 'How much cash does it hold?', 'How much did it invest in R&D?', 'Did Apple buy back shares?', 'Compare revenue over three years'].forEach((q) => assert.ok(!isInvestQuestion(q), q)));
ok('more invest questions detected', () => ['Is Apple a buy?', 'Is MSFT worth buying?', 'Buy or sell NVDA?', 'Which is safer, Apple or Microsoft?', 'What stocks should I buy?', 'Can I buy Apple?', 'Is Apple a good long-term investment?', 'Is it a good time to buy AAPL?', 'Is it undervalued?'].forEach((q) => assert.ok(isInvestQuestion(q), q)));

// CHECKS 2: annual values are distinct periods (deduped across filings), newest tag wins, values formatted.
const row = (start, end, val, accn, filed, form = '10-K') => ({ start, end, val, accn, filed, form, fy: 2026, fp: 'FY' });
const cf = { facts: { 'us-gaap': {
  Revenues: { units: { USD: [row('2017-10-01', '2018-09-29', 265e9, 'a-18', '2018-11-05')] } },
  RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: [
    row('2023-10-01', '2024-09-28', 391e9, 'a-24', '2024-11-01'), row('2023-10-01', '2024-09-28', 391e9, 'a-26', '2026-11-03'),
    row('2024-09-29', '2025-09-27', 416e9, 'a-26', '2026-11-03'), row('2025-09-28', '2026-09-26', 478.8e9, 'a-26', '2026-11-03'),
    row('2026-03-29', '2026-06-27', 109e9, 'a-q3', '2026-07-31', '10-Q'),
  ] } },
} } };
ok('annual revenue: 3 distinct years, latest filing, growth computed', () => {
  const f = buildFacts(cf, 320193, 'AAPL', { 'a-26': 'aapl-20260926.htm' });
  const annual = f.filter((x) => x.kind === 'annual');
  assert.deepEqual(annual.map((x) => x.end), ['2026-09-26', '2025-09-27', '2024-09-28']);
  assert.equal(annual[2].accn, 'a-26');
  assert.ok(annual.every((x) => x.url.startsWith('https://www.sec.gov/Archives/edgar/data/320193/')));
  assert.equal(f.find((x) => x.kind === 'quarter'), undefined, 'quarter older than the latest year is dropped');
  assert.equal(formatValue(f.find((x) => x.kind === 'change')), '+15.1%');
  assert.equal(formatValue(annual[0]), '$478.8 billion');
  assert.equal(formatValue({ unit: 'USD', value: 4719.2e9 }), '$4.72 trillion');
});
ok('no % change when the base is negative or the change is beyond 100%', () => {
  const mk = (a, b) => ({ facts: { 'us-gaap': { NetCashProvidedByUsedInOperatingActivities: { units: { USD: [row('2024-01-01', '2024-12-31', b, 'p', '2025-02-01'), row('2025-01-01', '2025-12-31', a, 'n', '2026-02-01')] } } } } });
  const change = (a, b) => buildFacts(mk(a, b), 1, 'X').find((x) => x.kind === 'change');
  assert.equal(change(-147.8e9, -42e9), undefined);
  assert.equal(change(-10e9, 5e9), undefined);
  assert.equal(change(25e9, 10e9), undefined);
  assert.equal(formatValue(change(11e9, 10e9)), '+10.0%');
});
ok('bank revenue: the larger current tag wins a tie', () => {
  const bank = { facts: { 'us-gaap': {
    RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: [row('2025-01-01', '2025-12-31', 20e9, 'b', '2026-02-01')] } },
    Revenues: { units: { USD: [row('2025-01-01', '2025-12-31', 182.4e9, 'b', '2026-02-01')] } },
  } } };
  assert.equal(formatValue(buildFacts(bank, 1, 'X').find((x) => x.metric === 'Revenue')), '$182.4 billion');
});
ok('stale tag (last used years ago) is dropped', () => {
  const stale = { facts: { 'us-gaap': { ...cf.facts['us-gaap'], LongTermDebtNoncurrent: { units: { USD: [{ end: '2014-06-30', val: 1e9, accn: 'old', filed: '2014-08-01', form: '10-Q' }] } } } } };
  assert.equal(buildFacts(stale, 1, 'X').find((x) => x.metric === 'Long-term debt'), undefined);
});
ok('earnings 8-K needs Item 2.02', () => {
  const sub = { filings: { recent: { form: ['8-K', '8-K', '10-K'], items: ['5.02', '2.02,9.01', ''], accessionNumber: ['x1', 'x2', 'x3'], filingDate: ['', '', ''], reportDate: ['', '', ''], primaryDocument: ['a', 'b', 'c'] } } };
  const p = pickFilings(sub);
  assert.equal(p['8-K'].accn, 'x2');
  assert.equal(p['10-K'].accn, 'x3');
});

// CHECKS 11: exhibit type and description come from the filing index page, not the file name.
ok('filing index rows parsed', () => {
  const html = `<table class="tableFile"><tr><th>Seq</th></tr>
         <tr>
            <td scope="row">1</td>
            <td scope="row">8-K</td>
            <td scope="row"><a href="/ix?doc=/Archives/edgar/data/1/0001/nvda-20261117.htm">nvda-20261117.htm</a> &nbsp;&nbsp;<span style="color: green">iXBRL</span></td>
            <td scope="row">8-K</td>
            <td scope="row">26811</td>
         </tr>
         <tr class="blueRow">
            <td scope="row">2</td>
            <td scope="row">EARNINGS PRESENTATION SLIDES &amp; MORE</td>
            <td scope="row"><a href="/Archives/edgar/data/1/0001/q3fy27pr.htm">q3fy27pr.htm</a></td>
            <td scope="row">EX-99.1</td>
            <td scope="row">348063</td>
         </tr></table>`;
  assert.deepEqual(parseIndex(html), [
    { desc: '8-K', href: '/Archives/edgar/data/1/0001/nvda-20261117.htm', type: '8-K' },
    { desc: 'EARNINGS PRESENTATION SLIDES & MORE', href: '/Archives/edgar/data/1/0001/q3fy27pr.htm', type: 'EX-99.1' },
  ]);
});

// CHECKS 15 + 16: company search. Rows are in the SEC list's own order (largest first) and use its spelling.
const list = indexCompanies(Object.fromEntries([
  ['AAPL', 'Apple Inc.', 1], ['MSFT', 'MICROSOFT CORP', 2], ['GOOGL', 'Alphabet Inc.', 3], ['GOOG', 'Alphabet Inc.', 3], ['AMZN', 'AMAZON COM INC', 4],
  ['META', 'Meta Platforms, Inc.', 5], ['BRK-B', 'BERKSHIRE HATHAWAY INC', 6], ['JPM', 'JPMORGAN CHASE & CO', 7], ['BAC', 'BANK OF AMERICA CORP /DE/', 8],
  ['MU', 'MICRON TECHNOLOGY INC', 9], ['KO', 'COCA COLA CO', 10], ['JNJ', 'JOHNSON & JOHNSON', 11], ['MCD', 'MCDONALDS CORP', 12], ['DIS', 'Walt Disney Co', 13],
  ['APP', 'AppLovin Corp', 14], ['AMAT', 'APPLIED MATERIALS INC /DE', 15], ['COKE', 'Coca-Cola Consolidated, Inc.', 16], ['APLE', 'Apple Hospitality REIT, Inc.', 17],
  ['ARE', 'ALEXANDRIA REAL ESTATE EQUITIES, INC.', 18], ['BBY', 'BEST BUY CO INC', 19], ['IT', 'GARTNER INC', 20], ['PAPL', 'Pineapple Financial Inc.', 21],
].map(([ticker, title, cik_str], i) => [i, { ticker, title, cik_str }])));
const ranked = (q) => rankCompanies(list, q).map((c) => c.ticker);
ok('search: aliases, hyphens, apostrophes, "and"', () => {
  for (const [q, t] of [['google', 'GOOGL'], ['Google', 'GOOGL'], ['facebook', 'META'], ['faceb', 'META'], ['coca-cola', 'KO'], ["mcdonald's", 'MCD'], ['McDonald’s', 'MCD'], ['johnson and johnson', 'JNJ'], ['brk.b', 'BRK-B'], ['disney', 'DIS']]) assert.equal(ranked(q)[0], t, q);
});
ok('search: order is exact ticker, exact name, name starts, ticker starts, word starts', () => {
  assert.deepEqual(ranked('app'), ['APP', 'AAPL', 'AMAT', 'APLE']);
  assert.deepEqual(ranked('apple'), ['AAPL', 'APLE']);
  assert.deepEqual(ranked('mic'), ['MSFT', 'MU']);
  assert.deepEqual(ranked('co'), ['KO', 'COKE', 'AMZN']);
  assert.deepEqual(ranked('ma'), ['AMAT']);
});
ok('search: one row per company, at most 6, nothing for junk', () => {
  assert.deepEqual(ranked('goog'), ['GOOGL']);
  assert.equal(rankCompanies(list, 'a').length, 6);
  for (const q of ['', ' ', '-', '$', "'", 'zzzz', 'constructor']) assert.deepEqual(ranked(q), [], q);
});
ok('answer lookup: same aliases and cleaning, but no word or ticker-prefix matches', () => {
  for (const [q, t] of [['Google', 'GOOGL'], ['GOOG', 'GOOGL'], ['coca-cola', 'KO'], ["McDonald's", 'MCD'], ['$aapl', 'AAPL'], ['JPMorgan', 'JPM']]) assert.equal(findCompany(list, q)?.ticker, t, q);
  for (const q of ['disney', 'materials', 'faceb', 'the', 'co', '-', '']) assert.equal(findCompany(list, q), null, q);
});
const realFetch = globalThis.fetch;
// CHECKS 23 + 28: runs before the SEC list is ever cached, with every network call failing.
const MY = { MAYBANK: ['Maybank', 'malayan banking', 'MBB', '1155', '1155.KL', 'Malayan Banking Berhad (Maybank)'], PBBANK: ['Public Bank', 'public bank bhd', 'pbb', '1295'], CIMB: ['cimb', 'CIMB Group', '1023'], TENAGA: ['Tenaga', 'tenaga nasional', 'TNB', '5347'], PCHEM: ['Petronas Chemicals', 'pchem', '5183'] };
globalThis.fetch = async () => { throw new Error('network used'); };
for (const [t, qs] of Object.entries(MY)) for (const q of [t, ...qs]) {
  const [a, b] = [await resolveCompany({}, q), await searchCompanies({}, q)];
  ok(`Malaysian company found with no network: ${q}`, () => { assert.equal(a?.ticker, t); assert.equal(b[0].ticker, t); assert.equal(companiesInQuestion([], `What was ${q}'s profit?`)[0]?.ticker, t); });
}
const partial = await searchCompanies({ SEC_CONTACT_EMAIL: 'test@example.com' }, 'mayb');
ok('half-typed Malaysian name still suggested when the SEC is down', () => assert.deepEqual(partial.map((c) => c.ticker), ['MAYBANK']));
for (const q of ['Gamuda', '7-Eleven Malaysia', '3182', 'Petronas', 'Petronas Gas', 'Genting Berhad', 'Nestle Malaysia']) {
  const r = await resolveCompany({}, q);
  ok(`other Malaysian company is not in the demo: ${q}`, () => { assert.equal(r, null); assert.ok(isOtherMalaysian(q)); });
}
ok('US names and question words are not taken for Malaysian companies', () => {
  for (const q of ['Apple', 'PCG', 'Bank of America', '3M', 'Zzzz Corp', 'JPMorgan']) assert.ok(!findMalaysian(q) && !isOtherMalaysian(q), q);
  assert.ok(namesOtherMalaysian("What was Gamuda's revenue?") && namesOtherMalaysian('7-Eleven Malaysia sales?'));
  assert.ok(!namesOtherMalaysian('What was revenue in 2025?'));
});
for (const [name, res] of [['503', new Response('', { status: 503 })], ['404', new Response('', { status: 404 })], ['empty list', new Response('{}')]]) {
  globalThis.fetch = async () => res;
  const err = await companyList({ SEC_CONTACT_EMAIL: 'test@example.com' }).then(() => null, (e) => e);
  ok(`company list failure (${name}) is an error, never "nothing found"`, () => assert.equal(err?.code, 502));
}
globalThis.fetch = realFetch;

// CHECKS 17: companies named in a question are offered; ordinary words are not companies.
ok('question names companies', () => {
  for (const [q, t] of [["What were Apple's sales?", ['AAPL']], ['what were apple’s sales', ['AAPL']], ['What are the main risks Apple lists?', ['AAPL']], ["What is McDonald's revenue?", ['MCD']],
    ['How much did Coca-Cola earn?', ['KO']], ['Did Bank of America grow?', ['BAC']], ['How is MSFT doing?', ['MSFT']], ['how did disney do', ['DIS']], ['Should I buy Apple or Microsoft?', ['AAPL', 'MSFT']],
    ["Google's profit", ['GOOGL']], ['Is Best Buy growing?', ['BBY']], ['Apple, Google, Microsoft and Meta revenue', ['AAPL', 'GOOGL', 'MSFT']]]) assert.deepEqual(companiesInQuestion(list, q).map((c) => c.ticker), t, q);
});
ok('question: a tiny company named like a plain word is offered only when written as a name', () => {
  const long = [...list, ...indexCompanies(Array.from({ length: 1000 }, (_, i) => ({ cik_str: 1000 + i, ticker: 'X' + i, title: 'Xx' + i }))), ...indexCompanies([{ cik_str: 9999, ticker: 'WOK', title: 'WORK Medical Ltd' }])];
  assert.deepEqual(companiesInQuestion(long, 'How many employees work there'), []);
  assert.deepEqual(companiesInQuestion(long, 'What did Work Medical earn').map((c) => c.ticker), ['WOK']);
});
ok('question names no company', () => ['What should I invest in?', 'What was revenue last year?', 'What are the main risks?', 'WHAT ARE THE RISKS OF IT?', 'Is it a good buy?', 'What does the CEO say about AI?', 'Which one is best?', ''].forEach((q) => assert.deepEqual(companiesInQuestion(list, q).map((c) => c.ticker), [], q)));

// CHECKS 24 + 25: every figure in the data file comes out unchanged, in RM or sen, linked to its page.
const DATA = JSON.parse(fs.readFileSync(new URL('../lib/my-companies.json', import.meta.url), 'utf8'));
ok('Malaysian figures: value, label, page, restated flag and link all come from the data file', () => {
  let n = 0;
  for (const row of MY_COMPANIES) {
    const src = DATA[row.ticker], out = malaysianData(row).facts.filter((f) => f.kind !== 'change');
    assert.equal(out.length, src.facts.length);
    src.facts.forEach((s, i) => {
      const f = out[i];
      assert.deepEqual([f.value, f.unit, f.metric, f.page, f.url, f.form], [s.value, s.unit, s.label.replace(/ \(sen\)$/, ''), s.printedPage, `${src.url}#page=${s.pdfPage}`, src.report]);
      assert.equal(f.period.includes('(restated)'), s.restated);
      assert.ok(f.period.includes(s.year + '-12-31'));
      const shown = formatValue(f);
      assert.match(shown, s.unit === 'sen' ? /^-?[\d.]+ sen$/ : /^-?RM[\d.]+ (billion|trillion)$/);
      const back = parseFloat(shown.replace('RM', '')) * (s.unit === 'sen' ? 1 : /trillion/.test(shown) ? 1e12 : 1e9);
      assert.ok(Math.abs(back - s.value) <= (s.unit === 'sen' ? 0 : /trillion/.test(shown) ? 5e9 : 5.01e6), `${shown} for ${s.value}`);
      assert.ok(isSourceUrl(f.url));
      n++;
    });
  }
  console.log(`   ${n} figures checked`);
});
ok('Malaysian year-on-year change follows the US rule: none across a loss', () => {
  const ch = (t, k) => malaysianData(MY_COMPANIES.find((c) => c.ticker === t)).facts.find((f) => f.key === k && f.kind === 'change');
  assert.equal(formatValue(ch('MAYBANK', 'profitYear')), '+3.1%');
  assert.equal(ch('PCHEM', 'profitYear'), undefined);
  assert.equal(ch('MAYBANK', 'operatingCash'), undefined);
  assert.equal(ch('MAYBANK', 'dividend'), undefined, 'no 2024 dividend in the data');
});
ok('links: only the 6 allowed https hosts', () => {
  for (const h of ['www.sec.gov', 'maybank.listedcompany.com', 'www.publicbankgroup.com', 'www.cimb.com', 'www.tnb.com.my', 'www.petronas.com']) assert.ok(isSourceUrl(`https://${h}/a.pdf#page=2`), h);
  for (const u of ['http://www.cimb.com/a', 'https://cimb.com/a', 'https://evil.listedcompany.com/a', 'https://www.cimb.com.evil.com/a', 'https://www.cimb.com@evil.com/a', 'https://www.cimb.com:8443/a', 'javascript:alert(1)', '', null]) assert.ok(!isSourceUrl(u), String(u));
});
ok('typed RM and sen figures are caught', () => {
  assert.equal(maskUncited('Profit was RM10.83 billion, or RM 5, and 87.05 sen or 63 sen a share {MAYBANK-F1}.').text, `Profit was ${REMOVED}, or ${REMOVED} and ${REMOVED} or ${REMOVED} a share {MAYBANK-F1}.`);
});

// CHECKS 19: demo plan limits, and the cookie as untrusted input.
const NOW = 1.8e12;
const ask = (u, ...t) => { const r = takeQuestion(u, t); assert.ok(r.usage, r.error); return r.usage; };
ok('demo plan: 5 companies with 15 questions each, 6th company and 16th question refused', () => {
  let u = startPlan(cleanUsage({ free: 'AAPL', n: 10 }), NOW);
  for (const t of ['AAPL', 'MSFT', 'KO', 'JPM', 'BRK-B']) for (let i = 0; i < PLAN.questions; i++) u = cleanUsage(JSON.parse(JSON.stringify(ask(u, t))), NOW);
  assert.deepEqual(Object.values(u.plan.used), [15, 15, 15, 15, 15]);
  assert.match(takeQuestion(u, ['AAPL']).error, /15 questions/);
  assert.match(takeQuestion(u, ['META']).error, /covers 5 companies/);
  assert.deepEqual(endPlan(u), { free: 'AAPL', n: 10 }, 'the free count survives the plan');
});
ok('demo plan: every company in a compare question counts, a refused question counts nothing', () => {
  const u = startPlan(cleanUsage(null), NOW);
  assert.deepEqual(ask(u, 'AAPL', 'MSFT').plan.used, { AAPL: 1, MSFT: 1 });
  const full = { ...u, plan: { ...u.plan, used: { AAPL: 15, MSFT: 1, KO: 1, JPM: 1 } } };
  assert.ok(takeQuestion(full, ['MSFT', 'AAPL']).error);
  assert.ok(takeQuestion(full, ['META', 'DIS']).error);
  assert.deepEqual(full.plan.used, { AAPL: 15, MSFT: 1, KO: 1, JPM: 1 });
});
ok('demo plan: ends after 30 days, a second start keeps the counts', () => {
  const u = ask(startPlan(cleanUsage(null), NOW), 'AAPL');
  assert.equal(startPlan(u, NOW + 1), u);
  assert.ok(cleanUsage(u, NOW + 30 * 864e5 - 1).plan);
  assert.equal(cleanUsage(u, NOW + 30 * 864e5).plan, undefined);
});
ok('edited cookie: bad fields are dropped, not trusted', () => {
  for (const bad of [null, 5, 'x', [], {}, { free: {}, n: 'a' }, { n: -50 }, { plan: 1 }, { plan: { until: 'soon' } }, { plan: { until: NOW + 31 * 864e5, used: {} } }]) assert.deepEqual(cleanUsage(bad, NOW), { free: '', n: 0 }, JSON.stringify(bad));
  const u = cleanUsage(JSON.parse('{"free":"<b>","n":3,"plan":{"until":' + (NOW + 5) + ',"used":{"__proto__":1,"<i>":2,"A":-9,"B":"7","C":2,"D":1.5,"E":1,"F":1}}}'), NOW);
  assert.deepEqual(u, { free: '', n: 3, plan: { until: NOW + 5, used: { A: 0, B: 0, C: 2, D: 0, E: 1 } } });
});
ok('compare answers: plain rankings are caught, filing talk passes', () => {
  for (const s of ['Apple looks more attractive than Microsoft', 'JPM is the stronger company of the two', 'Apple is the better choice']) assert.ok(rankingViolation(s), s);
  assert.ok(!rankingViolation('Sales were stronger than last year.'));
});
ok('risk headings are read with and without a full stop; group titles are not risks', () => {
  const h = (s) => `<div><span style="font-weight:700">${s}</span></div><p>Text.</p>`;
  const page = (dot) => readFiling('<div>Item 1A. Risk Factors.</div>' + h('Risks Related to Our Ability to Grow Our Business') + ['fail to deliver parts on time', 'raise their prices without notice', 'stop making the parts we need'].map((x) => h('Our suppliers may one day ' + x + dot)).join('') + '<div>Item 1B. Unresolved</div>').headings;
  assert.equal(page('.').length, 3); assert.equal(page('').length, 3);
});
ok('free tier unchanged: 10 questions on the first company, compare may add others', () => {
  let u = cleanUsage(null);
  for (let i = 0; i < FREE_QUESTIONS; i++) u = ask(u, 'AAPL', 'MSFT');
  assert.deepEqual(u, { free: 'AAPL', n: 10 });
  assert.match(takeQuestion(u, ['AAPL']).error, /USD 5 for 5 companies/);
  assert.match(takeQuestion({ free: 'AAPL', n: 1 }, ['MSFT']).error, /USD 5 for 5 companies/);
});

// CHECKS 23: the chart shows only real yearly figures of one company, and only when the answer is about them.
const yr = (metric, end, value) => ({ metric, kind: 'annual', period: `fiscal year ended ${end}`, value });
const chartMeta = (facts, more = {}) => ({ facts: Object.fromEntries(facts.map((f, i) => [`X-F${i + 1}`, f])), companies: [{ name: 'X', factIds: facts.map((_, i) => `X-F${i + 1}`), ...more }] });
const apple = [yr('Revenue', '2026-09-26', '$478.8 billion'), yr('Revenue', '2025-09-27', '$416.2 billion'), yr('Net income', '2026-09-26', '$132.2 billion'), yr('Net income', '2025-09-27', '$112.0 billion'), yr('Dividends declared per share', '2026-09-26', '$1.05')];
ok('money is read with its size and currency', () => { assert.deepEqual(money('$787.0 million'), { unit: '$', n: 787e6 }); assert.equal(money('RM22.47 billion').unit, 'RM'); assert.equal(money('+15.1%'), null); });
ok('chart: years in order, share of the latest year', () => { const c = chartRows(chartMeta(apple), ['X-F1']); assert.deepEqual(c.rows.map((r) => r.year), ['2025', '2026']); assert.equal(c.kept, 28); assert.equal(c.rows[1].width, 100); });
ok('no chart when the answer is about something else', () => assert.equal(chartRows(chartMeta(apple), ['X-F5']), null));
ok('no chart for a loss year or a single year', () => { const loss = [...apple]; loss[3] = yr('Net income', '2025-09-27', '-$1.0 billion'); assert.equal(chartRows(chartMeta(loss), ['X-F1']), null); assert.equal(chartRows(chartMeta([apple[0], apple[2]]), ['X-F1']), null); });
ok('no chart for two companies', () => { const m = chartMeta(apple); m.companies.push(m.companies[0]); assert.equal(chartRows(m, ['X-F1']), null); });

// The daily AI limit, run on a real SQLite database through the few D1 calls it uses.
const sqlite = new DatabaseSync(':memory:');
const d1 = {
  prepare: (sql) => ({ sql, args: [], bind(...args) { return { ...this, args }; } }),
  batch: async (list) => list.map(({ sql, args }) => ({ results: sqlite.prepare(sql).all(...args) })),
};
const granted = [];
for (const day of ['2026-12-30', '2026-12-30', '2026-12-30', '2026-12-31']) granted.push(await takeAiCall(d1, 2, day));
ok('daily AI limit: the 3rd call on a limit of 2 is refused, the next day starts again', () => assert.deepEqual(granted, [true, true, false, true]));
const broken = await takeAiCall({ prepare: d1.prepare, batch: async () => { throw new Error('D1 down'); } }).then(() => 'allowed', () => 'stopped');
ok('daily AI limit: no database, no AI call', () => assert.equal(broken, 'stopped'));

// CHECKS 5: 25 calls through the shared gate take at least 2.4 s (≤ 10 a second).
const t0 = Date.now();
await Promise.all(Array.from({ length: 25 }, () => gate()));
const took = Date.now() - t0;
ok(`rate gate: 25 calls took ${took} ms (needs >= 2400)`, () => assert.ok(took >= 2400));

console.log(`\n${n} checks passed`);
