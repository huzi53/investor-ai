// Which yearly figures the chart under an answer may show. Pure: tested in test/selftest.mjs.
const SCALE = { thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 };
// "$478.8 billion" → { unit: "$", n: 478800000000 }. Anything else → null.
export function money(v) {
  const m = /^(-?)(\$|RM)([\d,.]+)(?: (thousand|million|billion|trillion))?$/.exec(String(v));
  return m && { unit: m[2], n: (m[1] ? -1 : 1) * Number(m[3].replace(/,/g, '')) * (SCALE[m[4]] || 1) };
}
// One company, and only when the answer itself uses its revenue or profit. At least two years with both figures.
// A year with a loss can't be drawn as a part of revenue, so then there is no chart at all.
export function chartRows(meta, usedIds) {
  const c = meta?.companies?.length === 1 && meta.companies[0];
  if (!c) return null;
  const facts = c.factIds.map((id) => meta.facts[id]).filter((f) => f?.kind === 'annual');
  const is = (names) => (f) => names.includes(c.my ? f.key : f.metric);
  const isRev = is(c.my ? ['revenue', 'operatingIncome'] : ['Revenue']);
  const isProfit = is(c.my ? ['profitYear'] : ['Net income']);
  if (!usedIds.some((id) => facts.includes(meta.facts[id]) && (isRev(meta.facts[id]) || isProfit(meta.facts[id])))) return null;
  const rows = facts.filter(isRev).map((rev) => ({ rev, profit: facts.find((f) => isProfit(f) && f.period === rev.period), r: money(rev.value) }))
    .filter((x) => x.profit && x.r).map((x) => ({ ...x, p: money(x.profit.value), end: /\d{4}-\d{2}-\d{2}/.exec(x.rev.period)?.[0] }))
    .sort((a, b) => (a.end < b.end ? -1 : 1)).slice(-3);
  if (rows.length < 2 || rows.some((x) => !x.end || !x.p || x.p.n <= 0 || x.p.n > x.r.n || x.p.unit !== x.r.unit)) return null;
  const max = Math.max(...rows.map((x) => x.r.n)), last = rows.at(-1);
  return { rows: rows.map((x) => ({ ...x, year: x.end.slice(0, 4), width: x.r.n / max * 100, part: x.p.n / x.r.n * 100 })), kept: Math.round(last.p.n / last.r.n * 100), unit: last.r.unit };
}
