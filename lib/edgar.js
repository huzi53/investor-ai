// SEC EDGAR access. Server-side only (EDGAR has no CORS). Every request goes through secFetch: one User-Agent with
// the contact email, a shared rate gate (max 10/s), and an in-memory cache.
// The contact email is never logged or sent to the browser; errors are reported as plain status codes only.

import { clean, norm } from './names.js';
import { MY_COMPANIES, findMalaysian, isOtherMalaysian } from './malaysia.js';

const SITE = 'Investor AI';
const GAP_MS = 110; // 10 requests a second at most, with a little margin

// Shared rate gate: each request reserves the next free slot from one timestamp and sleeps until it.
// (A timestamp, not a promise chain: a promise made in one request and awaited in another can hang in workerd.)
let nextSlot = 0;
export async function gate(now = Date.now) {
  const t = now();
  const slot = Math.max(t, nextSlot);
  nextSlot = slot + GAP_MS;
  if (slot > t) await new Promise((r) => setTimeout(r, slot - t));
}

// shortcut: per-isolate memory cache, lost on restart and not shared between Cloudflare locations; move to KV or the
// Cache API when the site goes live.
const cache = new Map();
const TTL = 6 * 3600e3;
const MAX_ENTRIES = 60;

// keep: false for big filing documents (megabytes of HTML); cache what you derive from them instead, with memo().
export async function secFetch(env, url, as = 'json', keep = true) {
  if (!/^https:\/\/(www|data)\.sec\.gov\//.test(url)) throw new Error('not an SEC url');
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < TTL) return hit.v;
  const email = (env.SEC_CONTACT_EMAIL || '').trim();
  if (!email) throw Object.assign(new Error('SEC contact email missing'), { code: 500 });
  await gate();
  const res = await fetch(url, { headers: { 'User-Agent': `${SITE} ${email}`, Accept: as === 'json' ? 'application/json' : 'text/html' }, signal: AbortSignal.timeout(25000) })
    .catch(() => { throw Object.assign(new Error('SEC did not answer'), { code: 502 }); });
  if (res.status === 404) return null;
  if (!res.ok) throw Object.assign(new Error(`SEC returned ${res.status}`), { code: 502 });
  const v = as === 'json' ? await res.json() : await res.text();
  if (keep) remember(url, v);
  return v;
}
function remember(key, v) {
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(key, { t: Date.now(), v });
}
export async function memo(key, make) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return hit.v;
  const v = await make();
  remember(key, v);
  return v;
}


export const pad = (cik) => String(cik).padStart(10, '0');
const noDash = (accn) => accn.replace(/-/g, '');
export const folderUrl = (cik, accn) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${noDash(accn)}/`;
export const indexUrl = (cik, accn) => `${folderUrl(cik, accn)}${accn}-index.htm`;

// ── Company lookup: ticker or name ──
// Names people use that are not in the SEC list.
const ALIASES = new Map([['google', 'GOOGL'], ['facebook', 'META']]);
const asTicker = (s) => String(s ?? '').trim().toUpperCase().replace(/^\$/, '').replace(/\./g, '-'); // BRK.B = BRK-B
const byTicker = (list, t) => list.find((c) => c.tickers.includes(t));
const exact = (list, q) => byTicker(list, ALIASES.get(norm(q)) || asTicker(q));

// One row per company (CIK): share classes such as GOOG and GOOGL are the same filings. The SEC lists the main one first.
export function indexCompanies(raw) {
  const rows = new Map();
  for (const c of Object.values(raw || {})) {
    const row = rows.get(c.cik_str);
    if (row) row.tickers.push(c.ticker);
    else rows.set(c.cik_str, { cik: c.cik_str, ticker: c.ticker, name: c.title, tickers: [c.ticker], clean: clean(c.title), norm: norm(c.title) });
  }
  return [...rows.values()];
}
export const companyList = (env) => memo('companies', async () => {
  const list = indexCompanies(await secFetch(env, 'https://www.sec.gov/files/company_tickers.json', 'json', false));
  if (!list.length) throw Object.assign(new Error('SEC company list missing'), { code: 502 }); // never "nothing found"
  return list;
});

// For answering: stricter than the suggestions below, because the first company asked about is the visitor's free one.
export function findCompany(list, query) {
  const name = norm(query);
  return exact(list, query) || (name && list.find((c) => c.norm === name)) || (name.length >= 3 && list.find((c) => c.norm.startsWith(name))) || null;
}
// The Malaysian companies need no SEC call. Another Malaysian company must not turn into a US one with a similar name.
export const resolveCompany = async (env, query) => findMalaysian(query) || (isOtherMalaysian(query) ? null : findCompany(await companyList(env), query));

export async function searchCompanies(env, query) {
  const mine = findMalaysian(query);
  if (mine) return [mine];
  if (isOtherMalaysian(query)) return rankCompanies(MY_COMPANIES, query);
  try { return rankCompanies([...MY_COMPANIES, ...await companyList(env)], query); } catch (e) {
    const rows = rankCompanies(MY_COMPANIES, query); // SEC down: these still work
    if (rows.length) return rows;
    throw e;
  }
}

// For suggestions while typing: best match first, SEC list order (largest first) within a tier.
export function rankCompanies(list, query, max = 6) {
  const full = clean(query);
  if (!full) return [];
  const name = norm(query) || full;
  const ticker = asTicker(query);
  const top = exact(list, query);
  const alias = name.length >= 3 ? [...ALIASES].filter(([a]) => a.startsWith(name)).map(([, t]) => t) : [];
  const tier = (c) => (c === top ? 0
    : c.norm === name ? 1
    : (c.names || [c.norm]).some((n) => n.startsWith(name)) || c.clean.startsWith(full) || alias.includes(c.ticker) ? 2
    : c.tickers.some((t) => t.startsWith(ticker)) ? 3
    : c.norm.includes(' ' + name) ? 4 : 5);
  return list.map((c) => ({ c, t: tier(c) })).filter((x) => x.t < 5).sort((a, b) => a.t - b.t).slice(0, max).map((x) => x.c);
}

// Companies a question names ("What were Apple's sales?"). Only offered as buttons, never picked for the visitor.
// shortcut: word lists, not language understanding; a rare wrong offer is harmless because the visitor chooses.
const ORDINARY = new Set(`a about after all also am an any are as ask at be been best better between buy by can cash change compare
  could debt did do does dividend dividends earn earnings explain fiscal for from general get give good growth had has have hold how i if in
  income invest investment is it its last latest list long made main make many margin market me money more most much my net new now of
  on one or our over own paid pay price profit profits quarter question report revenue revenues risk risks sale sales sell share shares should
  show since so stock stocks tell than that their them there they this to total up us was we were what when where which who why will
  with worth would year years you your & bank business energy financial first gas global health international national oil power services technology united water`.split(/\s+/));
const NOT_TICKERS = new Set('AI AND API ARS CAPEX CEO CFO COO DPS EBIT EBITDA EPS ESG ETF FCF FY GAAP IPO IT OR PDF PE QA RD ROE ROI SEC UK US USA USD'.split(' '));
export function companiesInQuestion(list, question, max = 3) {
  const text = String(question);
  const words = text.split(/[\s,;:?!()"“”/]+/).map((w) => w.replace(/\.+$/, '')).filter(Boolean).slice(0, 60);
  const forms = (s) => [s.replace(/['’]s?$/i, ''), s]; // "Apple's" is Apple, but "McDonald's" is MCDONALDS
  const typed = new Set(words.flatMap(forms).flatMap((w) => clean(w).split(' ')));
  const near = list.filter((c) => c.norm.split(' ').some((w) => typed.has(w))); // one pass, then only these are compared
  const shouting = !/[a-z]/.test(text);

  const named = (s, first) => {
    const mine = findMalaysian(s);
    if (mine) return [mine];
    if (/^\$[A-Za-z]/.test(s) || (/^[A-Z][A-Z.-]{1,5}$/.test(s) && !shouting && !NOT_TICKERS.has(s))) {
      const c = byTicker(list, asTicker(s));
      if (c) return [c];
    }
    const name = norm(s);
    const parts = name.split(' ');
    if (name.length < 2 || (parts.length === 1 && ORDINARY.has(name))) return [];
    // A plain word ("work", "launch") is also the name of some tiny company, so without a capital letter that means
    // something, only the largest companies count.
    const big = (c) => parts.length > 1 || (/^[A-Z]/.test(s) && !first) || list.indexOf(c) < 1000;
    const one = byTicker(list, ALIASES.get(name)) || near.find((c) => c.norm === name && big(c));
    if (one) return [one];
    if (parts.every((w) => ORDINARY.has(w))) return [];
    let hits = near.filter((c) => c.norm.startsWith(name + ' ') && big(c));
    if (!hits.length && name.length >= 4) {
      hits = near.filter((c) => (c.norm.endsWith(' ' + name) || c.norm.includes(` ${name} `)) && big(c)); // Disney: WALT DISNEY
      if (hits.length > 1 && !/^[A-Z]/.test(s)) return [];
    }
    return parts.length === 1 && hits.length > 8 ? [] : hits; // "First", "American": too general to mean one company
  };

  const found = new Set();
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(4, words.length - i); n > 0; n--) { // longest name first: "Bank of America" before "Bank"
      const phrase = words.slice(i, i + n).join(' ');
      const hits = forms(phrase).map((s) => named(s, i === 0)).find((h) => h.length);
      if (!hits) continue;
      hits.forEach((c) => found.add(c));
      i += n - 1;
      break;
    }
  }
  return [...found].slice(0, max);
}

// ── Filings: the latest of each report type ──
// 8-K counts as an earnings release only when it carries Item 2.02.
const TYPES = [
  ['10-K', /^(10-K|20-F)$/, 'Annual report (Form 10-K)'],
  ['10-Q', /^10-Q$/, 'Quarterly report (Form 10-Q)'],
  ['8-K', /^8-K$/, 'Earnings release (Form 8-K, Item 2.02)'],
  ['ARS', /^ARS$/, 'Annual report to shareholders (ARS, PDF)'],
  ['Prospectus', /^(S-1|F-1|424B\d)$/, 'Prospectus (S-1 / 424B)'],
];

export function pickFilings(sub) {
  const r = sub.filings.recent;
  const out = {};
  for (let i = 0; i < r.form.length; i++) {
    for (const [key, re, label] of TYPES) {
      if (out[key] || !re.test(r.form[i])) continue;
      if (key === '8-K' && !/(^|,)2\.02(,|$)/.test(r.items[i] || '')) continue;
      out[key] = { key, label, form: r.form[i], accn: r.accessionNumber[i], filed: r.filingDate[i], period: r.reportDate[i] || '', doc: r.primaryDocument[i] };
    }
  }
  return out;
}

// Exact link for a filing: its main document when known, else its index page.
export function filingUrl(cik, f) {
  return f.doc ? folderUrl(cik, f.accn) + f.doc : indexUrl(cik, f.accn);
}

// ── Numbers: XBRL companyfacts only ──
// Each metric lists tags in order of preference; per company the tag with the newest period wins. For revenue, ties
// go to the largest latest value: a bank can tag fee income alone as RevenueFromContract..., total net revenue as Revenues.
const METRICS = [
  ['Revenue', 'USD', ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'RevenuesNetOfInterestExpense', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax'], false, 'largest'],
  ['Net income', 'USD', ['NetIncomeLoss', 'ProfitLoss']],
  ['Operating income', 'USD', ['OperatingIncomeLoss']],
  ['Diluted earnings per share', 'USD/shares', ['EarningsPerShareDiluted']],
  ['Dividends declared per share', 'USD/shares', ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid']],
  ['Dividends paid (cash)', 'USD', ['PaymentsOfDividends', 'PaymentsOfDividendsCommonStock']],
  ['Cash from operations', 'USD', ['NetCashProvidedByUsedInOperatingActivities']],
  ['Total assets', 'USD', ['Assets'], true],
  ['Total liabilities', 'USD', ['Liabilities'], true],
  ['Cash and cash equivalents', 'USD', ['CashAndCashEquivalentsAtCarryingValue'], true],
  ['Long-term debt', 'USD', ['LongTermDebtNoncurrent', 'LongTermDebt'], true],
];

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;

// Dedupe by period: the same period repeats across later filings; keep the latest filed (it carries restatements).
function byPeriod(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = (r.start || '') + '|' + r.end;
    const old = m.get(k);
    if (!old || r.filed > old.filed) m.set(k, r);
  }
  return [...m.values()].sort((a, b) => (a.end < b.end ? 1 : -1));
}

// Builds the numbered facts table. Every fact carries the accession of the filing that reported it.
export function buildFacts(companyFacts, cik, ticker, filingsByAccn = {}) {
  const g = companyFacts?.facts?.['us-gaap'] || {};
  const facts = [];
  const add = (metric, unit, r, period, kind) => facts.push({
    id: `${ticker}-F${facts.length + 1}`, metric, unit, kind, value: r.val, period, end: r.end, form: r.form, accn: r.accn, filed: r.filed,
    url: filingsByAccn[r.accn] ? folderUrl(cik, r.accn) + filingsByAccn[r.accn] : indexUrl(cik, r.accn),
  });
  // A tag the company stopped using years ago (JPMorgan's long-term debt: last 2014) must not pass as current.
  // (filed dates, not period ends: some facts end in the far future, e.g. debt maturities)
  const latest = Object.values(g).reduce((a, t) => Object.values(t.units || {}).flat().reduce((b, r) => (r.filed > b ? r.filed : b), a), '');
  const cutoff = latest ? new Date(Date.parse(latest) - 2 * 365 * 864e5).toISOString().slice(0, 10) : '';
  for (const [metric, unit, tags, instant, tie] of METRICS) {
    // the tag whose newest data point is most recent
    let best = null;
    for (const t of tags) {
      const rows = g[t]?.units?.[unit];
      if (!rows?.length) continue;
      const top = rows.reduce((a, r) => (!a || r.end > a.end ? r : a), null);
      const newest = top.end;
      if (!best || newest > best.newest || (tie === 'largest' && newest === best.newest && Math.abs(top.val) > Math.abs(best.top.val))) best = { rows, newest, top };
    }
    if (!best || best.newest < cutoff) continue;
    const rows = best.rows.filter((r) => /^(10-K|10-Q|20-F|10-K\/A|10-Q\/A)$/.test(r.form));
    if (instant) {
      const pts = byPeriod(rows.filter((r) => !r.start));
      if (pts[0]) add(metric, unit, pts[0], `as of ${pts[0].end}`, 'instant');
      continue;
    }
    const annual = byPeriod(rows.filter((r) => r.start && days(r.start, r.end) > 350 && days(r.start, r.end) < 380)).slice(0, 3);
    annual.forEach((r) => add(metric, unit, r, `fiscal year ended ${r.end}`, 'annual'));
    const q = byPeriod(rows.filter((r) => r.start && days(r.start, r.end) > 80 && days(r.start, r.end) < 100))[0];
    if (q && (!annual[0] || q.end > annual[0].end)) add(metric, unit, q, `quarter ended ${q.end}`, 'quarter');
    // Year-on-year change, computed here (never by the model) and cited to the newer filing. Left out when the base
    // is zero or negative, or the change is beyond ±100%: such percentages mislead (JPMorgan's cash from operations).
    const pct = annual[1] && annual[1].val > 0 ? ((annual[0].val - annual[1].val) / annual[1].val) * 100 : null;
    if (pct !== null && Math.abs(pct) <= 100) {
      add(`${metric}, change vs prior year`, '%', { ...annual[0], val: Math.round(pct * 10) / 10 }, `fiscal year ended ${annual[0].end} vs ${annual[1].end}`, 'change');
    }
  }
  return facts;
}

export function formatValue(f) {
  const v = f.value;
  if (f.unit === '%') return `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
  if (f.unit === 'USD/shares') return `$${v.toFixed(2)}`;
  if (f.unit === 'sen') return `${v} sen`;
  const a = Math.abs(v), s = (v < 0 ? '-' : '') + (f.unit === 'MYR' ? 'RM' : '$');
  if (a >= 1e12) return `${s}${(a / 1e12).toFixed(2)} trillion`;
  if (a >= 1e9) return `${s}${(a / 1e9).toFixed(f.unit === 'MYR' ? 2 : 1)} billion`;
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(1)} million`;
  return `${s}${a.toLocaleString('en-US')}`;
}

// ── Filing text: plain text and one "Item" section ──
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', mdash: '—', ndash: '–' };
export function htmlToText(html) {
  return html
    .replace(/<(script|style|ix:header)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|tr|li|h\d|table)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
    .replace(/[ \t ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

// Filing HTML → { text, headings }: bold/italic runs are marked first, so risk-factor headings can be found even when
// a filer splits one heading across several styled spans.
const B = '\u0002', BE = '\u0003';
export function readFiling(html) {
  const marked = html.replace(/<span[^>]*font-(?:style:\s*italic|weight:\s*(?:700|bold))[^>]*>([^<]*)<\/span>/gi, `${B}$1${BE}`);
  const raw = htmlToText(marked).replace(new RegExp(`${BE}[ \\t]*${B}`, 'g'), '');
  const risk = section(raw, ...RISK, 400000);
  const all = [...new Set([...risk.matchAll(new RegExp(`${B}([^${B}${BE}]{40,400})${BE}`, 'g'))].map((m) => m[1].trim()).filter((h) => !/^the (above|following) summary/i.test(h)))];
  const sentences = all.filter((h) => /\.$/.test(h));
  // Amazon and Tesla write their headings without a full stop; group titles ("Risks Related to…") are not risks.
  const headings = sentences.length >= 3 ? sentences : all.filter((h) => !/^(risks? relat|item\s*\d)/i.test(h));
  return { text: raw.replace(new RegExp(`[${B}${BE}]`, 'g'), ''), headings };
}

// The longest stretch from a start heading to an end heading (the table of contents gives short false matches).
export function section(text, startRe, endRe, max) {
  let best = '';
  const starts = [...text.matchAll(startRe)];
  for (const s of starts) {
    const rest = text.slice(s.index);
    const e = rest.slice(20).search(endRe);
    const chunk = e > 0 ? rest.slice(0, e + 20) : rest.slice(0, max);
    if (chunk.length > best.length) best = chunk;
  }
  return best.slice(0, max);
}

export const RISK = [/(?:^|\n)[\u0002\u0003]*Item\s*1A\.?[\s\u0002\u0003]*Risk\s+Factors\.?[\s\u0002\u0003]*\n/gi, /Item\s*1B\.?|Item\s*1C\.?|Item\s*2\.?\s*Properties/i];
export const MDA = [/(?:^|\n)[\u0002\u0003]*Item\s*7\.?\s*Management.s\s+Discussion/gi, /Item\s*7A\.?|Item\s*8\.?\s*Financial\s+Statements/i];
export const MDA_Q = [/(?:^|\n)[\u0002\u0003]*Item\s*2\.?\s*Management.s\s+Discussion/gi, /Item\s*3\.?\s*Quantitative|Item\s*4\.?\s*Controls/i];

// The company's own name as it writes it ("JPMorgan Chase & Co."), from the dei:EntityRegistrantName tag of a small
// filing; EDGAR's company lists use capitals ("JPMORGAN CHASE & CO").
export async function registrantName(env, cik, f, fallback) {
  if (!f || fallback !== fallback.toUpperCase()) return fallback;
  return memo('name:' + cik, async () => {
    const h = (await secFetch(env, filingUrl(cik, f), 'text', false)) || '';
    const m = h.match(/name="dei:EntityRegistrantName"[^>]*>([\s\S]*?)<\/ix:nonNumeric>/i);
    const n = m && htmlToText(m[1]).trim();
    return n && n.length < 120 ? n : fallback;
  });
}

// One filing's documents with their exhibit type and description, read from the filing's index page
// (file names are not reliable: NVIDIA's earnings release is "q3fy27pr.htm").
export function parseIndex(html) {
  return [...String(html).matchAll(/<tr[^>]*>\s*<td[^>]*>\d+<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>\s*<a href="([^"]+)"[^>]*>[^<]*<\/a>[\s\S]*?<\/td>\s*<td[^>]*>([^<]*)<\/td>/g)]
    .map((m) => ({ desc: htmlToText(m[1]), href: m[2].replace(/^\/ix\?doc=/, ''), type: m[3].trim() }));
}
async function exhibits(env, cik, accn) {
  return memo('idx:' + accn, async () => parseIndex((await secFetch(env, indexUrl(cik, accn), 'text', false)) || ''));
}
const abs = (href) => (href.startsWith('http') ? href : 'https://www.sec.gov' + href);

// The six report rows for one company: each is a filing link, or null = not filed on EDGAR in its recent filings.
// Earnings release = EX-99.1 of the latest Item 2.02 8-K. Investor deck = an EX-99 exhibit described as a
// presentation or slides, on one of the latest four Item 2.02 / 7.01 8-Ks.
export const REPORTS = [
  ['10-K', 'Annual report (Form 10-K)'],
  ['10-Q', 'Quarterly report (Form 10-Q)'],
  ['earnings', 'Earnings release (8-K, Ex-99.1)'],
  ['deck', 'Investor presentation (8-K, Ex-99)'],
  ['ARS', 'Annual report to shareholders (ARS)'],
  ['Prospectus', 'Prospectus (S-1 / 424B)'],
];
export async function reportRows(env, cik, sub) {
  const f = pickFilings(sub);
  const r = sub.filings.recent;
  const row = (_key, x) => x &&{ form: x.form, filed: x.filed, url: x.url || filingUrl(cik, x) };
  const found = { '10-K': row('10-K', f['10-K']), '10-Q': row('10-Q', f['10-Q']), ARS: row('ARS', f.ARS), Prospectus: row('Prospectus', f.Prospectus) };
  if (f['8-K']) {
    const ex = (await exhibits(env, cik, f['8-K'].accn)).find((d) => /^EX-99(\.0?1)?$/i.test(d.type));
    found.earnings = ex && { form: '8-K ' + ex.type, filed: f['8-K'].filed, url: abs(ex.href) };
  }
  const recent8k = r.form.map((_, i) => i).filter((i) => r.form[i] === '8-K' && /(^|,)(2\.02|7\.01)(,|$)/.test(r.items[i] || '')).slice(0, 4);
  for (const i of recent8k) {
    const d = (await exhibits(env, cik, r.accessionNumber[i])).find((x) => /^EX-99/i.test(x.type) && /presentation|slides|deck/i.test(x.desc + ' ' + x.href));
    if (d) { found.deck = { form: '8-K ' + d.type, filed: r.filingDate[i], url: abs(d.href) }; break; }
  }
  const since = r.filingDate[r.filingDate.length - 1] || '';
  return REPORTS.map(([key, label]) => ({ key, label, ...(found[key] || { url: null, note: `Not filed on EDGAR for this company (checked its recent filings${since ? ' since ' + since : ''})` }) }));
}
