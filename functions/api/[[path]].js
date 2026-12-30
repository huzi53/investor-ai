// Investor AI: every /api/* request (Cloudflare Pages Function). Static pages come straight from public/.
// POST /api/ask streams one answer as NDJSON lines: status → meta (companies, facts, sources) → text → done.
// Secrets (env.ANTHROPIC_API_KEY, env.SEC_CONTACT_EMAIL) stay on the server and are never logged or echoed.
import Anthropic from '@anthropic-ai/sdk';
import * as E from '../../lib/edgar.js';
import { MY_NAMES, NOT_YET, isOtherMalaysian, malaysianData, namesOtherMalaysian } from '../../lib/malaysia.js';
import { FREE_QUESTIONS, PLAN, cleanUsage, startPlan, endPlan, takeQuestion } from '../../lib/plan.js';
import { takeAiCall } from '../../lib/budget.js';
import { isInvestQuestion, picksViolation, rankingViolation, uncitedNumbers, HOW_TO_COMPARE, ADVISER_QUESTIONS } from '../../public/guard.js';

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-6';
const MAX_COMPANIES = 3;

const json = (code, body, headers = {}) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

// ── Usage: the free tier and the demo plan (rules in lib/plan.js). ──
// shortcut: an unsigned cookie, so a visitor can reset it by clearing cookies; move to KV + Google login before payments.
const readUsage = (req) => {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)ia_usage=([^;]+)/);
  try { return cleanUsage(JSON.parse(atob(decodeURIComponent(m[1])))); } catch { return cleanUsage(null); }
};
const usageCookie = (u) => `ia_usage=${encodeURIComponent(btoa(JSON.stringify(u)))}; Path=/; Max-Age=${30 * 86400}; SameSite=Lax; HttpOnly`;

const usageView = (env, u) => ({
  free: u.free, used: u.n, limit: FREE_QUESTIONS, demo: !(env.ANTHROPIC_API_KEY || '').trim(),
  plan: u.plan ? { until: u.plan.until, used: u.plan.used, companies: PLAN.companies, questions: PLAN.questions } : null,
});

async function readBody(request) {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) throw Object.assign(new Error('json only'), { code: 415 });
  const buf = await request.arrayBuffer();
  if (buf.byteLength > 32768) throw Object.assign(new Error('Your message is too long. Start a new chat or shorten it.'), { code: 413 });
  return JSON.parse(new TextDecoder().decode(buf));
}

// One company's data: filings list, XBRL facts, and the filing text the question needs.
// The raw EDGAR JSON (several MB per company) is not kept; only what is built from it is cached, so memory stays small
// (the local runtime crashed twice with the raw files cached; a Worker has 128 MB).
const companyCore = (env, c) => E.memo('core:' + c.cik, async () => {
  const sub = await E.secFetch(env, `https://data.sec.gov/submissions/CIK${E.pad(c.cik)}.json`, 'json', false);
  if (!sub) return null;
  const filings = E.pickFilings(sub);
  const reports = await E.reportRows(env, c.cik, sub);
  const r = sub.filings.recent;
  const docByAccn = Object.fromEntries(r.accessionNumber.map((a, i) => [a, r.primaryDocument[i]]));
  const cf = await E.secFetch(env, `https://data.sec.gov/api/xbrl/companyfacts/CIK${E.pad(c.cik)}.json`, 'json', false);
  return { filings, reports, facts: cf ? E.buildFacts(cf, c.cik, c.ticker, docByAccn) : [] };
});

async function companyData(env, c, need) {
  if (c.my) return malaysianData(c);
  const core = await companyCore(env, c);
  if (!core) return { ...c, facts: [], sections: [], risks: [], filings: E.REPORTS.map(([key, label]) => ({ key, label, url: null, note: 'Not filed on EDGAR for this company' })) };
  const { filings, reports, facts } = core;
  const sections = [];
  const addSection = (label, url, text) => text && sections.push({ id: `${c.ticker}-S${sections.length + 1}`, label, url, text });
  const k = filings['10-K'];
  let risks = [];
  if (k && (need.risk || need.mda)) {
    const url = E.filingUrl(c.cik, k);
    const parts = await E.memo('parts:' + url, async () => {
      const html = await E.secFetch(env, url, 'text', false);
      if (!html) return null;
      const { text, headings } = E.readFiling(html);
      return { risks: headings.slice(0, 8), risk: E.section(text, ...E.RISK, 20000), mda: E.section(text, ...E.MDA, 16000) };
    });
    if (parts) {
      risks = parts.risks.map((h) => ({ text: h, url }));
      if (need.risk) addSection(`Annual report: Risk Factors (filed ${k.filed})`, url, parts.risk.slice(0, need.compare ? 10000 : 20000));
      if (need.mda) addSection(`Annual report: Management's Discussion (filed ${k.filed})`, url, parts.mda);
    }
  }
  const er = reports.find((x) => x.key === 'earnings');
  if (er.url && need.earnings) {
    const text = await E.memo('text:' + er.url, async () => { const h = await E.secFetch(env, er.url, 'text', false); return h ? E.htmlToText(h).slice(0, 12000) : ''; });
    addSection(`Earnings release, ${er.form} (filed ${er.filed})`, er.url, text);
  }
  const name = await E.registrantName(env, c.cik, filings['8-K'] || filings['10-Q'], c.name);
  return {
    ...c, name, facts, sections, risks,
    filings: reports,
  };
}

const SYSTEM = `You answer questions about US-listed companies and a few Malaysian ones, using only the filing data given to you.

Rules:
1. Never type a money amount, percentage, per-share figure or count. Write the fact ID in curly braces instead, e.g. "Revenue was {AAPL-F1} in the year ended 26 September 2026." The page replaces each ID with the exact value and a link to the filing. Years, dates and form names (10-K, Item 1A) are fine to type. This also covers figures you read in the filing sections (growth rates, totals, counts): never copy them; say the point in words ("sales grew") and cite the section ID. The page deletes any figure you type.
2. You may not calculate new figures. Year-on-year changes are already in the facts table; use their IDs. They already carry + or -, so write "Revenue was {AAPL-F1} ({AAPL-F4} on the year before)", never "up {AAPL-F4}" or "a change of {AAPL-F4}".
3. Every paragraph or bullet that uses a filing section must end with that section's ID in curly braces, once, e.g. {AAPL-S1} (rule 6 has the one exception, for risks).
4. If the data given does not answer the question, say so plainly and say which filing would. Do not guess or use outside knowledge for facts. Never say data was "provided" or "given": say "This demo could not read that part of the filing" and name the filing.
5. Never tell anyone to buy, sell or hold any security, never rank companies or call one a better investment, never suggest how to split money, and never ask about the reader's age, income, savings or goals. Never predict a share price, and never say whether a company is good, safe, healthy or fairly priced. You explain what the filings say.
6. Plain words, short paragraphs or bullet points. A question about figures gets only the figures asked for, in at most 60 words, with no added reasons. Any other question gets at most 90. For a question about risks: at most three bullets of up to 12 words, no source ID on each, and one closing line "More in the filing:" with the section ID once. For US companies explain a term the first time, in brackets: revenue (total sales, or total income for a bank), net income (profit), diluted earnings per share (profit per share, counting shares that could still be issued). Write dates like 26 September 2026 and say "the year ended", not "fiscal year". No headings, no tables, no preamble. Always answer in English, whatever language the question is in.`;

const COMPARE_RULES = `This is a comparison question. Write only, in at most 80 words: one short bullet per company with its sales or income, then its profit, and nothing else, each with its fact IDs, starting with the company's name in bold. Say the year once, in the first bullet, unless the years differ. Then one short bullet per company naming the first two risk factors in its filing with the section ID. The page shows the full table itself. Do not say which company is better, safer or a better investment, do not use the words buy, sell, hold, recommend or rank, and do not draw a conclusion. The page adds the how-to-compare steps and questions for a licensed adviser itself.`;

// Added to the question only when a Malaysian company is in it.
const MY_RULES = `About the Malaysian companies (figures in RM or sen):
- You have only the key figures in the facts table, from each company's own published report. You have no risk factors or other report text. If the question needs anything else, say this demo holds only the key figures and cite the report's section ID; do not cite it otherwise, because every figure already links to its page. Never add anything from memory. Write no risk bullet for them.
- Use the measure's name exactly as the facts table gives it (a bank's "Net operating income" or "Net income" is its total income: write "total income (the report calls it 'Net income')" with the report's own name inside, and never call it revenue or profit). After "attributable to equity holders" or "attributable to owners" write "(the shareholders' part)". Say "restated" where the table does.
- Give only the figures that were asked for, and do not explain what you left out. A plain question gets at most 60 words.
- The rules against advice and rankings apply to them in full.`;
const CURRENCY_RULE = `- RM and US dollars are different money. Never say an RM amount is larger or smaller than a $ amount, and never convert. Say once, in words, that the amounts are in different currencies and are not converted.`;

function factsTable(companies) {
  return companies.map((c) => [`Company: ${c.name} (${c.ticker})`, ...c.facts.map((f) => `{${f.id}} ${f.metric}, ${f.period}: ${E.formatValue(f)} (from ${f.form} filed ${f.filed})`)].join('\n')).join('\n\n');
}
function sectionsText(companies) {
  return companies.flatMap((c) => c.sections.map((s) => `<section id="${s.id}" title="${s.label}">\n${s.text}\n</section>`)).join('\n\n');
}

export async function onRequest(context) {
  const { request, env } = context;
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  try {
    if (path === '/api/usage' && request.method === 'GET') {
      // ?reset=1 clears the prototype's free-question count (for testing on a phone).
      const url = new URL(request.url);
      if (url.searchParams.get('reset') && /^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return json(200, { reset: true }, { 'set-cookie': 'ia_usage=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly' });
      return json(200, usageView(env, readUsage(request)));
    }
    // Demo checkout: POST starts the plan, DELETE ends it. No payment details exist anywhere.
    if (path === '/api/plan' && (request.method === 'POST' || request.method === 'DELETE')) {
      const u = (request.method === 'POST' ? startPlan : endPlan)(readUsage(request));
      return json(200, usageView(env, u), { 'set-cookie': usageCookie(u) });
    }
    if (path === '/api/companies' && request.method === 'GET') {
      const q = (new URL(request.url).searchParams.get('q') || '').slice(0, 60);
      const rows = await E.searchCompanies(env, q);
      return json(200, { companies: rows.map(({ ticker, name }) => ({ ticker, name })), ...(!rows.length && isOtherMalaysian(q) ? { note: `"${q.trim()}" is ${NOT_YET}` } : {}) });
    }
    if (path === '/api/ask' && request.method === 'POST') return await ask(context, await readBody(request));
    return json(404, { error: 'not found' });
  } catch (err) {
    return json(err.code >= 400 && err.code < 500 ? err.code : 500, { error: err.code >= 400 && err.code < 500 ? err.message : err.code === 502 ? 'The SEC filings website did not answer. Try again in a minute.' : 'Something went wrong. Try again in a minute.' });
  }
}

async function ask(context, body) {
  const { request, env } = context;
  const question = String(body.question || '').trim().slice(0, 1500);
  const names = String(body.companies || '').split(/[,;]|\s+vs\.?\s+/i).map((s) => s.trim()).filter(Boolean);
  // The page asks for a stream and gets its refusals as events too: browsers log every 4xx reply as a console error.
  const refuse = (code, body) => (/ndjson/.test(request.headers.get('accept') || '')
    ? new Response(JSON.stringify({ t: body.limit ? 'limit' : 'error', v: body.error }) + '\n', { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } })
    : json(code, body));
  if (!question) return refuse(400, { error: 'Type a question.' });
  if (names.length > MAX_COMPANIES) return refuse(400, { error: `You can compare up to ${MAX_COMPANIES} companies at a time. Remove some and try again.` });
  const invest = isInvestQuestion(question) || names.length > 1;
  const usage = readUsage(request);

  // Before the stream starts: find the companies and check the free limit, so errors are plain JSON and the usage
  // cookie can go in the response headers.
  let companies0 = [], counted = null;
  if (names.length) {
    const found = await Promise.all(names.map((n) => E.resolveCompany(env, n)));
    const missing = names.filter((_, i) => !found[i]);
    const notYet = missing.filter(isOtherMalaysian);
    if (notYet.length) return refuse(404, { error: `${notYet.join(', ')}: ${NOT_YET}` });
    if (missing.length) return refuse(404, { error: `Not found on SEC EDGAR: ${missing.join(', ')}. This demo covers US-listed companies that file with the SEC and 5 Malaysian companies (${MY_NAMES}). Try the ticker (stock code), for example AAPL or MAYBANK.` });
    companies0 = found.filter((c, i) => found.findIndex((d) => d.cik === c.cik) === i);
    const taken = takeQuestion(usage, companies0.map((c) => c.ticker));
    if (taken.error) return refuse(402, { error: taken.error, limit: true });
    counted = taken.usage;
  }

  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const enc = new TextEncoder();
  const send = (o) => w.write(enc.encode(JSON.stringify(o) + '\n'));
  const headers = { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', ...(counted ? { 'set-cookie': usageCookie(counted) } : {}) };

  const run = async () => {
    // "What should I invest in?" with no company: fixed guidance, no data and no model needed.
    if (!names.length) {
      // The question may name a company: offer it as a button. The fixed guidance must work even if EDGAR does not.
      const offer = await E.companyList(env).then((l) => E.companiesInQuestion(l, question))
        .catch((e) => { const mine = E.companiesInQuestion([], question); if (invest || mine.length) return mine; throw e; });
      if (offer.length) await send({ t: 'offer', v: offer.map(({ ticker, name }) => ({ ticker, name })) });
      if (!invest && offer.length) { await send({ t: 'done', uncited: [] }); return; }
      if (!invest && namesOtherMalaysian(question)) { await send({ t: 'error', v: `Other Malaysian companies are ${NOT_YET} Type one of them in the Company box.` }); return; }
      if (!invest) { await send({ t: 'error', v: `Which company? Type a company name or stock code (for example Apple or AAPL) in the Company box. Malaysian companies in this demo: ${MY_NAMES}.` }); return; }
      await send({ t: 'meta', mode: 'compare', companies: [], how: HOW_TO_COMPARE, adviser: ADVISER_QUESTIONS });
      await send({ t: 'text', v: 'This site does not pick investments for you. It can show you what companies\' own filings say, side by side. Type one to three companies in the Company box (for example "AAPL, MSFT") and ask "compare them" to see their numbers and, for US companies, their own risk factors. The steps below show how to compare, and the questions at the end are for a licensed adviser.' });
      await send({ t: 'done', uncited: [] });
      return;
    }

    const asksRisk = /\brisk|danger|threat|worr|uncertain|lawsuit|competition|compet/i.test(question);
    const need = {
      compare: invest,
      risk: invest || asksRisk,
      earnings: /\b(quarter|latest|recent|earnings|guidance|outlook|news|this year)\b/i.test(question),
    };
    need.mda = !need.risk && !need.earnings;
    const mine = companies0.filter((c) => c.my);
    await send({ t: 'status', v: `Reading ${companies0.map((c) => c.name).join(', ')} filings${mine.length ? '' : ' on SEC EDGAR'}…` });
    const companies = await Promise.all(companies0.map((c) => companyData(env, c, need)));
    const sources = Object.fromEntries(companies.flatMap((c) => c.sections.map((s) => [s.id, { label: s.label, url: s.url }])));
    const facts = Object.fromEntries(companies.flatMap((c) => c.facts.map((f) => [f.id, { metric: f.metric, kind: f.kind, period: f.period, value: E.formatValue(f), form: f.form, filed: f.filed, url: f.url, ...(f.key ? { key: f.key, page: f.page } : {}) }])));
    await send({
      t: 'meta', mode: invest ? 'compare' : 'answer', facts, sources,
      companies: companies.map((c) => ({ ticker: c.ticker, name: c.name, ...(c.my ? { my: true } : {}), filings: c.filings, risks: c.risks, factIds: c.facts.map((f) => f.id) })),
      ...(invest ? { how: HOW_TO_COMPARE, adviser: ADVISER_QUESTIONS } : {}),
    });

    // No risk text exists for the Malaysian companies: a fixed answer, so the AI cannot fill in from memory.
    if (mine.length === companies.length && asksRisk) {
      await send({ t: 'text', v: `This demo holds only the key figures for ${companies.map((c) => c.name).join(' and ')}, not what the reports say about risks. Read the report itself: ${companies.map((c) => `{${c.ticker}-S1}`).join(' ')}` });
      await send({ t: 'done', uncited: [], usage: counted });
      return;
    }

    const apiKey = (env.ANTHROPIC_API_KEY || '').trim();
    if (!apiKey) {
      await send({ t: 'text', v: 'Demo answer: add your API key to switch on written answers. The numbers below are real, and each one links to the filing it comes from.' });
      await send({ t: 'done', uncited: [], demo: true, usage: counted });
      return;
    }

    if (!await takeAiCall(env.DB)) {
      await send({ t: 'text', v: 'The site has reached its daily limit of AI answers. ' + (invest ? 'The numbers and filing links below are still real.' : "You can still open the company's filings below.") + ' Try again tomorrow.' });
      await send({ t: 'done', uncited: [], usage: counted });
      return;
    }
    const hard = invest || companies.length > 1 || /\b(why|explain|analy[sz]e|trend|over time|compare)\b/i.test(question) || question.length > 200;
    const model = hard ? SONNET : HAIKU;
    await send({ t: 'status', v: 'Writing the answer…', model });
    const history = (Array.isArray(body.history) ? body.history : []).slice(-4)
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
      .map((m) => ({ role: m.role, content: m.text.slice(0, 3000) }));
    while (history.length && history[0].role !== 'user') history.shift();
    const userText = `<facts>\n${factsTable(companies)}\n</facts>\n\n<filing_sections>\n${sectionsText(companies) || '(none fetched for this question)'}\n</filing_sections>\n\n${invest ? COMPARE_RULES + '\n\n' : ''}${mine.length ? MY_RULES + (mine.length < companies.length ? '\n' + CURRENCY_RULE : '') + '\n\n' : ''}Question: ${question}`;
    const params = {
      model, max_tokens: 8000,
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      output_config: { effort: hard ? 'medium' : 'low' },
      messages: [...history, { role: 'user', content: userText }],
    };
    const client = new Anthropic({ apiKey });
    // Sonnet 5.6 can decline in a safety category; server-side fallback re-runs it on another model. Haiku has none.
    const stream = model === SONNET
      ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : client.messages.stream(params);

    let text = '';
    for await (const ev of stream) {
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') text += ev.delta.text;
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === 'refusal') text = 'The AI declined to answer this question. Try asking about a specific figure or risk in the filings.';
    else if (final.stop_reason === 'max_tokens') text += '\n\n(The answer was cut off. Ask a narrower question.)';
    // Every answer is checked for recommendation language before any of it is shown.
    if (picksViolation(text) || (invest && rankingViolation(text))) {
      text = 'The written answer was held back because it sounded like a recommendation. This site does not pick investments. ' + (invest ? 'Use the numbers, filings and risk factors below' : 'Open the filings below to check the facts') + ', and speak to a licensed adviser.';
    }
    await send({ t: 'text', v: text });
    await send({ t: 'done', uncited: uncitedNumbers(text), usage: counted, model: final.model, tokens: { in: final.usage.input_tokens, cacheRead: final.usage.cache_read_input_tokens || 0, cacheWrite: final.usage.cache_creation_input_tokens || 0, out: final.usage.output_tokens } });
  };

  // shortcut: a question is counted when it starts, even if EDGAR or the Claude API then fails.
  const done = run().catch(async (err) => {
    if (err instanceof Anthropic.AuthenticationError) console.warn('Claude API refused the API key (401). Check ANTHROPIC_API_KEY in .dev.vars.'); // no key value logged
    const msg = err instanceof Anthropic.AuthenticationError ? 'Demo answer: add your API key to switch on written answers. The key that is set was not accepted.'
      : err instanceof Anthropic.RateLimitError ? 'The AI service is busy. Try again in a minute.'
      : err instanceof Anthropic.APIError ? `The AI service had a problem (error ${err.status}). Try again later.`
      : err.code === 502 ? 'SEC EDGAR did not answer. Try again in a minute.'
      : 'Something went wrong while reading the filings. Try again in a minute.';
    await send({ t: 'error', v: msg + (counted ? ' This try still counts towards your question limit.' : '') });
  }).finally(() => w.close());
  context.waitUntil?.(done);
  return new Response(readable, { headers });
}
