// The 5 Malaysian companies. Their figures were read off the official reports into my-companies.json (never edited or
// added to here); there is no filing text, so nothing else about them can be answered. No SEC or network call.
import DATA from './my-companies.json' with { type: 'json' };
import { clean, norm } from './names.js';

export const MY_NAMES = 'Maybank, Public Bank, CIMB, Tenaga and Petronas Chemicals';
export const NOT_YET = `not in this demo yet. The 5 Malaysian companies in it are ${MY_NAMES}.`;

// PCG is a US ticker (PG&E), so on its own it must not silently mean Petronas Chemicals.
const US_TICKERS = new Set(['pcg']);
// Same row shape as the SEC list, so search ranks both together.
export const MY_COMPANIES = Object.values(DATA).map((c) => {
  const names = [...new Set([norm(c.name.replace(/\(.*\)/, '')), ...c.aliases.map(norm)])].filter((n) => !US_TICKERS.has(n));
  return { cik: 'MY-' + c.code, my: true, ticker: c.ticker, name: c.name, tickers: [c.ticker, c.code], clean: clean(c.name), norm: names[0], names };
});

// Exact name, alias, ticker or Bursa code only ("PETRONAS" alone could be several listed companies).
const bare = (q) => String(q ?? '').trim().replace(/\.KL$/i, '');
export function findMalaysian(query) {
  const q = bare(query), name = norm(q), ticker = q.toUpperCase().replace(/^\$/, '');
  return MY_COMPANIES.find((c) => c.tickers.includes(ticker) || (name && (c.names.includes(name) || norm(c.name) === name))) || null;
}

// Names only, to say "not in this demo yet" instead of offering a US company that merely sounds alike.
// shortcut: the well-known ones; any other name still gets the general not-found message, which also names the 5.
const OTHERS = ['petronas', 'petronas gas', 'petronas dagangan', 'petgas', 'petdag', 'gamuda', 'genting', 'axiata', 'maxis', 'celcomdigi', 'sime darby', 'sunway', 'rhb', 'hong leong',
  'ambank', 'ammb', 'affin', 'bank islam', 'ytl', 'top glove', 'hartalega', 'ihh', 'press metal', 'ioi', 'kuala lumpur kepong', 'klk', 'airasia', 'westports', 'inari', 'mr diy',
  '99 speed mart', '7 eleven malaysia', 'fgv', 'sp setia', 'kpj', 'padini'];
export function isOtherMalaysian(query) {
  if (findMalaysian(query)) return false;
  const name = norm(bare(query));
  return /^\d{4}$/.test(name) || /\b(malaysian?|berhad|bhd)\b/i.test(query) || OTHERS.some((o) => name === o || name.startsWith(o + ' '));
}
export const namesOtherMalaysian = (question) => {
  const q = ` ${clean(String(question).replace(/['’]s\b/gi, '').replace(/[?!:;()"“”/]/g, ' '))} `;
  return /\b(malaysian?|berhad|bhd)\b/.test(q) || OTHERS.some((o) => q.includes(` ${o} `));
};

const FLOWS = new Set(['revenue', 'operatingIncome', 'operatingProfit', 'profitYear', 'netProfit', 'eps', 'operatingCash', 'dividend']);
export function malaysianData(row) {
  const c = DATA[row.ticker];
  const facts = [];
  const page = (f) => `${c.url}#page=${f.pdfPage}`;
  const add = (f, rest) => facts.push({ id: `${c.ticker}-F${facts.length + 1}`, key: f.metric, form: c.report, filed: c.reportDate, page: f.printedPage, url: page(f), ...rest });
  for (const f of c.facts) {
    const metric = f.label.replace(/ \(sen\)$/, ''); // the value itself says "sen"
    const flow = FLOWS.has(f.metric);
    const end = f.year + c.yearEnd.slice(4), restated = f.restated ? ' (restated)' : '';
    add(f, { metric, unit: f.unit, kind: flow ? 'annual' : 'instant', value: f.value, period: `${flow ? 'fiscal year ended' : 'as of'} ${end}${restated}` });
    // Year-on-year change: the same rule as buildFacts() in edgar.js.
    const last = flow && f.year === c.yearEnd.slice(0, 4) && c.facts.find((x) => x.metric === f.metric && +x.year === +f.year - 1);
    const pct = last && last.value > 0 ? ((f.value - last.value) / last.value) * 100 : null;
    if (pct !== null && Math.abs(pct) <= 100) add(f, { metric: `${metric}, change vs prior year`, unit: '%', kind: 'change', value: Math.round(pct * 10) / 10, period: `fiscal year ended ${end} vs ${last.year}${c.yearEnd.slice(4)}${last.restated ? ' (restated)' : ''}` });
  }
  return {
    ...row, name: c.name, facts, risks: [],
    sections: [{ id: `${c.ticker}-S1`, label: c.report, url: c.url, text: 'Only the key figures of this report are in this demo. Its text is not included.' }],
    filings: [{ key: 'report', label: c.report, url: c.url, note: c.reportDate ? `dated ${c.reportDate}` : `year ended ${c.yearEnd}` }],
  };
}
