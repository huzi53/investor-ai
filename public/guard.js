// Answer guards, shared by the server (functions/) and the page. Pure functions; tested by test/selftest.mjs.

// Source tokens the model writes instead of figures: {AAPL-F3} is a fact (the page swaps it for the value +
// filing link), {AAPL-S1} is a filing section (shown as a link).
export const FACT_TOKEN = /\{([A-Z0-9.\-]{1,12}-[FS]\d{1,3})\}/g;

// Text that is not a "number" per CHECKS.md: years, dates, form/item/exhibit names, quarter labels, list markers.
const EXEMPT = [
  /\b\d{4}-\d{2}-\d{2}\b/g, // ISO dates
  /\b(Form\s+)?(10-K|10-Q|8-K|20-F|6-K|S-1|F-1|424B\d|DEF 14A)(\/A)?\b/gi,
  /\bItems?\s+\d+[A-C]?(\.\d+)?\b/gi,
  /\bEx(hibit)?[-\s]?\d+(\.\d+)?\b/gi,
  /\b(Q[1-4]|H[12])\b/g,
  /\b(FY|CY|fiscal\s+(year\s+)?)?(19|20)\d{2}s?\b(?!\s?(?:%|percent\b|per cent\b|sen\b|thousand\b|million\b|billion\b|trillion\b|bn\b))/gi, // years: 2026, FY2026, fiscal 2025, 2020s, not "2000 million"
  /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}\b/g,
  /^\s*\d{1,2}[.)]\s/gm, // numbered list markers
];

// What counts as a number (CHECKS.md): money, percentages, magnitudes, comma-grouped counts, decimals (per-share
// figures) and bare numbers of 4+ digits. Small bare integers stay: product and note names (iPhone 16, Microsoft 365,
// Windows 11, S&P 500, 5G, COVID-19, Note 16) are not figures.
const FIGURE = /(?:[$€£]|\bRM|\bMYR)\s?\d[\d,.]*(\s?(billion|million|thousand|trillion|bn)\b)?|\d[\d,.]*\s?(%|percent\b|per cent\b|sen\b)|\d[\d,.]*\s?(billion|million|thousand|trillion|bn)\b|\b\d{1,3}(,\d{3})+(\.\d+)?\b|\b\d+\.\d+\b|\b\d{4,}\b/gi;

// The only sites an answer may link to: the SEC, and the 5 Malaysian companies' own report pages.
const SOURCE_HOSTS = new Set(['www.sec.gov', 'maybank.listedcompany.com', 'www.publicbankgroup.com', 'www.cimb.com', 'www.tnb.com.my', 'www.petronas.com']);
export function isSourceUrl(u) {
  try { const x = new URL(u); return x.protocol === 'https:' && SOURCE_HOSTS.has(x.host) && !x.username && !x.password; } catch { return false; }
}

export const REMOVED = '[number removed: no source]';

// Replaces figures the model typed itself (left after fact tokens and exempt text) so the page never
// shows a number without a filing link. Returns the cleaned text and what was removed.
export function maskUncited(text) {
  const kept = [];
  const hold = (m) => `\uE000${String.fromCharCode(0xE100 + kept.push(m) - 1)}\uE001`; // no digits inside
  let t = String(text).replace(FACT_TOKEN, hold);
  // "$2000" is money, not a year. Not a lookbehind in the pattern: older iPhones can't load a page that has one.
  for (const re of EXEMPT) t = t.replace(re, (m, ...a) => (/([$€£]|\bRM|\bMYR)\s?$/.test(a.at(-1).slice(0, a.at(-2))) ? m : hold(m)));
  const removed = [];
  t = t.replace(FIGURE, (m) => { removed.push(m.trim()); return REMOVED; });
  // restore twice: an exempt match can contain an earlier placeholder
  for (let i = 0; i < 2; i++) t = t.replace(/\uE000(.)\uE001/g, (_, c) => kept[c.charCodeAt(0) - 0xE100]);
  return { text: t, removed };
}
export const uncitedNumbers = (text) => maskUncited(text).removed;

// Recommendation language aimed at the reader: picks, buy/sell/hold calls, rankings, portfolio splits, questions
// about the reader's finances. Plain filing talk ("Apple sells iPhones", "both hold large cash balances", "capital
// allocation", "bought back shares") must pass. A hit replaces the written answer with a safe note.
const PICKS = [
  /(^|[.!?:;]\s+|\n\s*[-*•]?\s*)(buy|sell|hold|avoid)\b/i, // imperative: "Hold MSFT for now."
  /\b(you|investors|readers|one|i|we) (should|could|might|may want to|would) (buy|sell|hold|invest|consider (buying|selling|investing)|put|allocate|choose|pick|go with|avoid)\b/i,
  /\btime to (buy|sell|invest)\b|\binvestors (may|might) (want|wish) to\b|\b(shares?|stock|share price|stock price) (will|(is|are) (likely|expected) to) (rise|fall|go up|go down|climb|drop)\b/i,
  /\b(is|are|looks?|seems?|remains?)\s+(a\s+|an\s+)?(strong\s+|clear\s+)?(buy|sell|hold)\b/i,
  /\b(buy|sell|hold)\s+(rating|recommendation|signal|call)s?\b/i,
  /\b(strong buy|outperform|underperform|overweight|underweight|price target)\b/i,
  /\b(i|we) (recommend|suggest|advise)\b|\brecommendation\b|\bsuggest (you|that you)\b/i,
  /\b(rank|ranks|ranked|ranking|rankings)\b/i,
  /\b(better|best|top|safer|safest|worse|worst|good|great|safe|solid|attractive|bad|smart|wise)\s+(investment|buy|stock|pick|bet)s?\b/i,
  /\b(allocate|put|invest)\s+(\S+\s+){0,3}(of your|your money|your savings|your portfolio)|\bportfolio (split|mix|weight|allocation)\b|\bsplit your\b/i,
  /\b(undervalued|overvalued|cheap stock|bargain)\b/i,
  /\b(how old|your age|your income|your salary|your savings|your goals|risk tolerance|your net worth)\b/i,
];
export function picksViolation(text) {
  const hit = PICKS.find((re) => re.test(String(text)));
  return hit ? String(text).match(hit)[0].trim() : null;
}

// Compare answers only: plain rankings of one company over another ("stronger than last year" passes).
export const rankingViolation = (text) => /\b(more|less|most) (attractive|appealing)\b|\b(stronger|better|safer|weaker|best|strongest|safest) (choice|option|company|one|bank|business)\b/i.test(String(text));

// Questions asking for advice to the reader (what to invest in, whether to buy/sell): they go to compare + risks mode.
// Fact questions that merely use the words ("What does Apple sell?", "How much did it invest in R&D?") do not.
const INVEST_Q = [
  /\bshould (i|we|you)\b/i,
  /\b(what|which|where)\s+(should|to|do i|can i|would you)\b.{0,40}\b(invest|buy|put my)\b/i,
  /\b(can i|would you|whether to|time to)\s+(buy|sell|invest)\b/i,
  /\bwhat (stock|stocks|shares|company|companies)\b.{0,30}\b(invest|buy)\b/i,
  /\bwhich (one|stock|company|is)\b.{0,25}\b(better|best|safer)\b/i,
  /\b(good|great|safe|safer|bad|better|best|smart|wise)\s+(?:(?:long|short)[- ]term\s+)?(investment|stock|buy|pick|choice)s?\b/i,
  /\bworth (it|buying|investing|owning)\b/i,
  /\b(buy,? sell,? or hold|buy or sell|buy or hold|sell or hold)\b/i,
  /\b(is|are)\s+\S+(\s+\S+)?\s+a\s+(buy|sell)\b/i,
  /\b(undervalued|overvalued|price target|my portfolio|recommend)\b/i,
];
export const isInvestQuestion = (q) => INVEST_Q.some((re) => re.test(String(q)));

// Fixed compare-mode content: shown from code, never from the model.
export const HOW_TO_COMPARE = [
  'Compare the same kind of measure for each company over the same years: sales or income, profit, earnings per share and cash from operations. Labels differ: a Malaysian bank\'s "Net income" is its total income, not its profit.',
  'Look at the change against the year before (in brackets, where shown), not only the latest number. Open the filings to see earlier years.',
  'Check the balance sheet: cash, total liabilities and, where shown, long-term debt, as of the dates shown.',
  'Check dividends: the amount declared for each share, where shown. Never compare a ringgit (RM) amount with a US dollar ($) amount as if they were the same money.',
  'Read each company\'s own account of its risks. For US companies that is the Risk Factors section (Item 1A) of the annual report; for the Malaysian companies this demo holds only key figures, so open the report itself.',
];
export const ADVISER_QUESTIONS = [
  'Given my own situation, how much of my money should be in single company shares at all?',
  'Which of these companies\' risks matter most for someone like me, and why?',
  'What fees and taxes would I pay to buy and hold these shares from where I live?',
  'What other kinds of investment should I compare these with, given my goals?',
  'Are you licensed to give investment advice where I live, and how are you paid?',
];
