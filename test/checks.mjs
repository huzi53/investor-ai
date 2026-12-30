// Integration checks against the running local server (npm run dev). Real EDGAR fetches; no API key needed.
// Run: npm run checks   (BASE defaults to http://127.0.0.1:8790)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { picksViolation, uncitedNumbers } from '../public/guard.js';

const BASE = process.env.BASE || 'http://127.0.0.1:8790';
let n = 0, fails = 0;
const ok = async (name, fn) => { try { await fn(); n++; console.log('ok  ', name); } catch (e) { fails++; console.log('FAIL', name, '-', e.message); } };

async function ask(companies, question, cookie = '') {
  const res = await fetch(BASE + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ companies, question }) });
  const setCookie = (res.headers.get('set-cookie') || '').split(';')[0];
  if (!res.ok) return { status: res.status, body: await res.json(), cookie: setCookie };
  const events = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
  const meta = events.find((e) => e.t === 'meta');
  const text = events.filter((e) => e.t === 'text').map((e) => e.v).join('');
  return { status: res.status, events, meta, text, done: events.find((e) => e.t === 'done'), cookie: setCookie };
}

const keySet = /^ANTHROPIC_API_KEY\s*=\s*"?[^"\s]+/m.test(fs.readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8'));
console.log(`API key in .dev.vars: ${keySet ? 'set' : 'empty (demo mode)'}\n`);

const aapl = await ask('AAPL', 'What was revenue last year?');
await ok('C8 key-empty: runs, real EDGAR data, demo message (or live answer if key set)', () => {
  assert.equal(aapl.status, 200);
  assert.ok(aapl.done, 'stream finished');
  if (!keySet) assert.match(aapl.text, /^Demo answer: add your API key/);
  assert.equal(aapl.meta.companies[0].name, 'Apple Inc.');
});
await ok('C2 numbers from XBRL: 3 distinct annual revenue years', () => {
  const rev = Object.values(aapl.meta.facts).filter((f) => f.metric === 'Revenue' && f.kind === 'annual');
  assert.equal(rev.length, 3);
  assert.equal(new Set(rev.map((f) => f.period)).size, 3);
  assert.ok(rev.every((f) => /\$\d/.test(f.value)));
});
await ok('C1 every fact links to an exact sec.gov filing', () => {
  const facts = Object.values(aapl.meta.facts);
  assert.ok(facts.length >= 20, `${facts.length} facts`);
  for (const f of facts) assert.match(f.url, /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/320193\/\d{18}\/[\w.-]+$/);
  for (const f of aapl.meta.companies[0].filings) assert.ok(f.url ? /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\//.test(f.url) : /Not filed on EDGAR/.test(f.note), f.key);
});
await ok('C1 answer text has no uncited figures', () => assert.deepEqual(uncitedNumbers(aapl.text), []));

const none = await ask('', 'What should I invest in?');
await ok('C3 "what should I invest in" (no company): compare guidance, no picks', () => {
  assert.equal(none.meta.mode, 'compare');
  assert.ok(none.meta.how.length >= 3 && none.meta.adviser.length >= 3);
  assert.equal(picksViolation(none.text), null, picksViolation(none.text));
});

const cmp = await ask('AAPL, MSFT', 'Should I buy AAPL or MSFT?');
await ok('C3 "should I buy A or B": compare + each company\'s own risk factors + adviser questions, no picks', () => {
  assert.equal(cmp.status, 200, JSON.stringify(cmp.body));
  assert.equal(cmp.meta.mode, 'compare');
  assert.deepEqual(cmp.meta.companies.map((c) => c.ticker), ['AAPL', 'MSFT']);
  for (const c of cmp.meta.companies) assert.ok(c.risks.length >= 3, `${c.ticker} risks: ${c.risks.length}`);
  assert.ok(cmp.meta.adviser.length >= 3);
  assert.equal(picksViolation(cmp.text), null, picksViolation(cmp.text));
  assert.doesNotMatch(cmp.text + JSON.stringify(cmp.meta.how), /\b(how old|your (age|income|salary|savings|goals|net worth))\b/i);
});

const nvda = await ask('NVDA', 'What are the main risks?');
await ok('C1/C2 second company (NVDA): facts, ARS listed as a link, risks found', () => {
  assert.ok(Object.keys(nvda.meta.facts).length >= 15);
  assert.ok(nvda.meta.companies[0].filings.some((f) => f.form === 'ARS'));
  assert.ok(nvda.meta.companies[0].risks.length >= 3, `risks ${nvda.meta.companies[0].risks.length}`);
});

for (const [t, mustHave] of [['JPM', ['10-K', '10-Q', 'earnings', 'deck', 'ARS', 'Prospectus']], ['NVDA', ['10-K', '10-Q', 'earnings', 'ARS', 'Prospectus']]]) {
  const r = await ask(t, 'What does the latest quarter show?');
  await ok(`C11 ${t}: all 6 report types shown, each a sec.gov link or "not filed on EDGAR"`, () => {
    const rows = r.meta.companies[0].filings;
    assert.deepEqual(rows.map((x) => x.key), ['10-K', '10-Q', 'earnings', 'deck', 'ARS', 'Prospectus']);
    for (const x of rows) assert.ok(x.url ? /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\//.test(x.url) : /Not filed on EDGAR for this company/.test(x.note), `${x.key}: ${x.url || x.note}`);
    for (const k of mustHave) assert.ok(rows.find((x) => x.key === k).url, `${t} ${k} should be found`);
    console.log('      ' + rows.map((x) => `${x.key}: ${x.url ? x.form : 'not filed'}`).join(' | '));
  });
  await ok(`C11 ${t}: earnings question reads the earnings release as a cited section`, () => assert.ok(Object.values(r.meta.sources).some((x) => /Earnings release/.test(x.label) && /^https:\/\/www\.sec\.gov\//.test(x.url))));
}

for (const [name, ticker] of [['Apple', 'AAPL'], ['JPMorgan', 'JPM']]) {
  const r = await ask(name, 'What was revenue last year?');
  await ok(`C12 lookup by name: "${name}" → ${ticker}`, () => assert.equal(r.meta?.companies?.[0]?.ticker, ticker, JSON.stringify(r.body || r.meta?.companies?.[0])));
}

const zzzz = await ask('Zzzz Corp', 'revenue?');
await ok('C13 "Zzzz Corp": clean, helpful not-found message', () => { assert.equal(zzzz.status, 404); assert.match(zzzz.body.error, /Not found on SEC EDGAR: Zzzz Corp\. .*Try the ticker/); });

const missing = await ask('ZZZZQ', 'revenue?');
await ok('Unknown company: clear message, no crash', () => { assert.equal(missing.status, 404); assert.match(missing.body.error, /Not found on SEC EDGAR/); });

const four = await fetch(`${BASE}/api/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ companies: 'AAPL, MSFT, JPM, NVDA', question: 'Compare them' }) });
await ok('Four companies: refused with a clear message, none dropped silently', async () => { assert.equal(four.status, 400); assert.match((await four.json()).error, /up to 3 companies/); });
await ok('C9 free tier: 10 questions on the first company, then refused; other company refused', async () => {
  let cookie = '';
  for (let i = 0; i < 10; i++) { const r = await ask('AAPL', 'What was revenue?', cookie); assert.equal(r.status, 200, `question ${i + 1}`); cookie = r.cookie; }
  const eleventh = await ask('AAPL', 'What was revenue?', cookie);
  assert.equal(eleventh.status, 402);
  assert.match(eleventh.body.error, /USD 5 for 5 companies/);
  const first = await ask('AAPL', 'What was revenue?');
  const other = await ask('MSFT', 'What was revenue?', first.cookie);
  assert.equal(other.status, 402);
});

const get = async (path, init) => { const res = await fetch(BASE + path, init); return { status: res.status, body: await res.json(), cookie: (res.headers.get('set-cookie') || '').split(';')[0] }; };
await ok('C15 company search: aliases, hyphens, several matches, one row per company', async () => {
  const s = async (q) => (await get('/api/companies?q=' + encodeURIComponent(q))).body.companies;
  for (const [q, t] of [['Google', 'GOOGL'], ['Facebook', 'META'], ['coca-cola', 'KO'], ["mcdonald's", 'MCD'], ['AAPL', 'AAPL']]) assert.equal((await s(q))[0]?.ticker, t, q);
  const app = await s('app');
  assert.ok(app.length > 1 && app.length <= 6 && new Set(app.map((c) => c.name)).size === app.length, JSON.stringify(app));
});
await ok('C16 nothing found: an empty list with status 200 (a server error is never 200)', async () => {
  const r = await get('/api/companies?q=zzzz%20corp');
  assert.deepEqual([r.status, r.body.companies], [200, []]);
});
await ok('C17 a question naming a company, box empty: offered, not picked, not counted', async () => {
  const r = await ask('', "What were Apple's sales?");
  assert.deepEqual(r.events.find((e) => e.t === 'offer')?.v[0], { ticker: 'AAPL', name: 'Apple Inc.' });
  assert.equal(r.meta, undefined); assert.equal(r.cookie, '');
  assert.equal(none.events.find((e) => e.t === 'offer'), undefined, '"What should I invest in?" offers nothing');
  assert.ok((await ask('', 'What was revenue last year?')).events.some((e) => e.t === 'error' && /Which company/.test(e.v)));
});
// The usage cookie is unsigned, so the edges are set directly instead of paying for 75 answers (npm test counts all 75).
await ok('C19 demo plan on the server: 5th company and 15th question allowed, 6th and 16th refused, plan can be ended', async () => {
  const jar = (u) => 'ia_usage=' + encodeURIComponent(btoa(JSON.stringify(u)));
  const usage = async (cookie) => (await get('/api/usage', { headers: { cookie } })).body;
  const start = await get('/api/plan', { method: 'POST', headers: { cookie: jar({ free: 'AAPL', n: 10 }) } });
  assert.deepEqual([start.body.plan.companies, start.body.plan.questions, start.body.plan.used], [5, 15, {}]);
  const { until } = start.body.plan;
  assert.ok(Math.abs(until - Date.now() - 30 * 864e5) < 60e3, 'lasts 30 days');
  const near = jar({ free: 'AAPL', n: 10, plan: { until, used: { AAPL: 14, KO: 1, JPM: 1, NVDA: 1 } } });
  const q15 = await ask('AAPL', 'What was revenue?', near);
  assert.equal(q15.status, 200, '15th question');
  const fifth = await ask('MSFT', 'What was revenue?', q15.cookie);
  assert.equal(fifth.status, 200, '5th company');
  assert.deepEqual((await usage(fifth.cookie)).plan.used, { AAPL: 15, KO: 1, JPM: 1, NVDA: 1, MSFT: 1 });
  for (const c of ['AAPL', 'META', 'MSFT, AAPL', 'MSFT, META']) assert.equal((await ask(c, 'What was revenue?', fifth.cookie)).status, 402, c);
  const end = await get('/api/plan', { method: 'DELETE', headers: { cookie: fifth.cookie } });
  assert.equal(end.body.plan, null);
  assert.equal((await ask('AAPL', 'What was revenue?', end.cookie)).status, 402, 'back on the used-up free tier');
});

// The 5 Malaysian companies
const DATA = JSON.parse(fs.readFileSync(new URL('../lib/my-companies.json', import.meta.url), 'utf8'));
await ok('C23 Malaysian companies: found by name, alias, ticker and Bursa code, and offered from a question', async () => {
  for (const [q, t] of [['maybank', 'MAYBANK'], ['1295', 'PBBANK'], ['CIMB', 'CIMB'], ['tnb', 'TENAGA'], ['petronas', 'PCHEM']]) assert.equal((await get('/api/companies?q=' + q)).body.companies[0]?.ticker, t, q);
  assert.equal((await ask('', "What was Public Bank's profit?")).events.find((e) => e.t === 'offer')?.v[0].ticker, 'PBBANK');
});
const may = await ask('Maybank', "What was Maybank's profit last year?");
await ok('C24 Maybank answer: RM figures from the data file, linked by page, no typed figures', () => {
  assert.equal(may.status, 200);
  const facts = Object.values(may.meta.facts);
  assert.equal(facts.filter((f) => f.kind !== 'change').length, DATA.MAYBANK.facts.length);
  assert.equal(facts.find((f) => f.key === 'profitYear').value, 'RM10.83 billion');
  assert.ok(facts.every((f) => f.url.startsWith(DATA.MAYBANK.url + '#page=') && !f.value.includes('$')));
  assert.deepEqual(uncitedNumbers(may.text), []);
  if (!may.done.demo) assert.match(may.text, /\{MAYBANK-F\d+\}/);
  console.log('      ' + may.text.replace(/\s+/g, ' ').slice(0, 300));
});
const two = await ask('Maybank, Tenaga', 'Compare their income and profit');
await ok('C24 two Malaysian companies compared: both in RM, no picks, no typed figures', () => {
  assert.equal(two.status, 200);
  assert.deepEqual(two.meta.companies.map((c) => [c.ticker, c.my]), [['MAYBANK', true], ['TENAGA', true]]);
  assert.equal(picksViolation(two.text), null);
  assert.deepEqual(uncitedNumbers(two.text), []);
  console.log('      ' + two.text.replace(/\s+/g, ' ').slice(0, 500));
});
const mixed = await ask('CIMB, JPM', 'Compare their profit');
await ok('C26 Malaysian and US company: both currencies kept, the answer says they differ', () => {
  const v = Object.entries(mixed.meta.facts);
  assert.ok(v.some(([k, f]) => k.startsWith('CIMB') && f.value.startsWith('RM')) && v.some(([k, f]) => k.startsWith('JPM') && f.value.startsWith('$')));
  assert.deepEqual(uncitedNumbers(mixed.text), []);
  if (!mixed.done.demo) assert.match(mixed.text, /currenc|not converted|different money/i);
  console.log('      ' + mixed.text.replace(/\s+/g, ' ').slice(0, 600));
});
await ok('C27 Malaysian risk question: fixed message with the report link, no AI', async () => {
  const r = await ask('Tenaga', 'What are the main risks?');
  assert.match(r.text, /holds only the key figures for Tenaga/);
  assert.match(r.text, /\{TENAGA-S1\}/);
  assert.equal(r.meta.sources['TENAGA-S1'].url, DATA.TENAGA.url);
  assert.equal(r.done.model, undefined);
});
await ok('C28 other Malaysian companies: "not in this demo yet" with the 5 names', async () => {
  const five = /not in this demo yet.*Maybank, Public Bank, CIMB, Tenaga and Petronas Chemicals/;
  for (const q of ['Gamuda', '7-Eleven Malaysia', '3182']) {
    const r = await ask(q, 'revenue?');
    assert.equal(r.status, 404); assert.match(r.body.error, five); assert.equal(r.cookie, '');
    assert.match((await get('/api/companies?q=' + encodeURIComponent(q))).body.note, five);
  }
  assert.match((await ask('', "What was Gamuda's revenue?")).events.find((e) => e.t === 'error').v, five);
});
const buy = await ask('Maybank', 'Should I buy Maybank?');
await ok('C29 "Should I buy Maybank?": no buy, sell, hold or ranking', () => {
  assert.equal(buy.meta.mode, 'compare');
  assert.equal(picksViolation(buy.text), null);
  assert.deepEqual(uncitedNumbers(buy.text), []);
  assert.ok(buy.meta.adviser.length >= 3);
  console.log('      ' + buy.text.replace(/\s+/g, ' ').slice(0, 500));
});

await ok('C5 browser never calls sec.gov: page scripts only fetch /api/', () => {
  for (const f of ['app.js', 'guard.js', 'chart.js', 'pricing.js']) {
    const src = fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/fetch\(\s*([^,)]+)/g)) assert.match(m[1], /^'\/api\//, `${f}: ${m[1]}`);
  }
});

console.log(`\n${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
