// Question limits: the free tier and the demo plan. Pure functions, no network. The state travels in the ia_usage
// cookie, which the visitor can edit, so cleanUsage() rebuilds it from checked fields on every request.
export const FREE_QUESTIONS = 10;
export const PLAN = { companies: 5, questions: 15, days: 30 };

const planMs = PLAN.days * 864e5;
const isTicker = (t) => typeof t === 'string' && /^[A-Z][A-Z0-9-]{0,9}$/.test(t);
const count = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

export function cleanUsage(raw, now = Date.now()) {
  const u = raw && typeof raw === 'object' ? raw : {};
  const usage = { free: isTicker(u.free) ? u.free : '', n: count(u.n) };
  const p = u.plan;
  // An expired plan, or one that claims to run longer than a plan can, is no plan.
  if (p && Number.isFinite(p.until) && p.until > now && p.until <= now + planMs) {
    const used = Object.entries(p.used || {}).filter(([t]) => isTicker(t)).slice(0, PLAN.companies);
    usage.plan = { until: p.until, used: Object.fromEntries(used.map(([t, n]) => [t, count(n)])) };
  }
  return usage;
}

// Starting twice keeps the running plan, so a double tap cannot wipe its counts.
export const startPlan = (usage, now = Date.now()) => (usage.plan ? usage : { ...usage, plan: { until: now + planMs, used: {} } });
export const endPlan = ({ free, n }) => ({ free, n });

// One question about these companies: { usage } with it counted, or { error } when a limit is reached.
export function takeQuestion(usage, tickers) {
  if (usage.plan) {
    const before = usage.plan.used;
    const used = { ...before };
    for (const t of tickers) used[t] = (used[t] || 0) + 1; // every company in a compare question counts
    if (Object.keys(used).length > PLAN.companies) return { error: `Your demo plan covers ${PLAN.companies} companies. You have already asked about ${Object.keys(before).join(', ')}. Ask about one of those, or end the demo plan on the pricing page to start again.` };
    const over = tickers.filter((t) => used[t] > PLAN.questions);
    if (over.length) return { error: `You have used the ${PLAN.questions} questions your demo plan gives for ${over.join(' and ')}. Ask about another company in your plan, or end the demo plan on the pricing page to start again.` };
    return { usage: { ...usage, plan: { ...usage.plan, used } } };
  }
  // Free tier: the first company asked about, 10 questions. A compare question may add other companies.
  if (usage.free && !tickers.includes(usage.free)) return { error: `Your free company is ${usage.free}. More companies: USD 5 for 5 companies (demo checkout, nothing is charged).` };
  if (usage.n >= FREE_QUESTIONS) return { error: `You have used your ${FREE_QUESTIONS} free questions on ${usage.free}. More: USD 5 for 5 companies (demo checkout, nothing is charged).` };
  return { usage: { free: usage.free || tickers[0], n: usage.n + 1 } };
}
