// Chat page. Chats live in this browser (localStorage). Answers stream from /api/ask as NDJSON lines.
import { FACT_TOKEN, REMOVED, isSourceUrl, maskUncited } from '/guard.js';
import { chartRows } from '/chart.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 2026-09-26 → 26 Sep 2026, kept together on narrow screens.
const MONTHS = ' Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const dates = (html) => html.replace(/\b(\d{4})-(0[1-9]|1[0-2])-(\d{2})\b/g, (_, y, m, d) => `${+d}&nbsp;${MONTHS[+m]}&nbsp;${y}`);
const nb = (s) => dates(esc(s));
// Only SEC filings and the 5 Malaysian companies' reports are ever rendered as links.
const secHref = (u) => (isSourceUrl(u) ? esc(u) : null);
const link = (u, text, cls = '') => (secHref(u) ? `<a class="${cls}" href="${secHref(u)}" target="_blank" rel="noopener">${text}</a>` : text);

const SHORT = (co, my) => `AI answer from ${co ? co + "'s" : "companies'"} ${my || !co ? 'published' : 'SEC'} filings. General information only, not investment advice. Check the linked filing before you rely on any number.`;
const EXAMPLES = [
  ['AAPL', "What were Apple's sales and profit last year?", 'Apple'],
  ['AAPL', 'What risks does Apple list?', 'Apple'],
  ['AAPL', 'How much did Apple pay in dividends?', 'Apple'],
  ['MAYBANK', "What was Maybank's profit last year?", 'Maybank'],
  ['', 'What should I invest in?', 'General'],
];

// The browser may block or fill its storage: the page must work without it.
const read = (box, key) => { try { return window[box].getItem(key); } catch { return null; } };
const write = (box, key, v) => { try { window[box].setItem(key, v); return true; } catch { return false; } };
let chats = [];
try { const c = JSON.parse(read('localStorage', 'ia_chats')); if (Array.isArray(c)) chats = c.filter((x) => x?.id && Array.isArray(x.messages) && x.messages.every((m) => m?.role)); } catch { /* damaged: start empty */ }
for (const c of chats) for (const m of c.messages) if (m.role === 'assistant' && !m.done) { m.done = true; delete m.status; m.error ||= 'The answer stopped early. Try again.'; } // page closed or reloaded mid-answer
let current = chats.find((c) => c.id === read('sessionStorage', 'ia_current')) || null; // back from the pricing page: same chat
let busy = false;
const save = () => { if (!write('localStorage', 'ia_chats', JSON.stringify(chats.slice(0, 50)))) toast('This chat can\'t be saved in this browser.'); };

// ── Rendering ──
// Facts an answer uses, in the order it uses them: their place in this list is their note number.
const factIds = (text, meta) => [...new Set([...String(text).matchAll(FACT_TOKEN)].map((m) => m[1]))].filter((id) => meta?.facts?.[id]);
const curly = (html) => html.replace(/(^|[\s(])&#39;/g, '$1‘').replace(/&#39;/g, '’').replace(/&quot;([^&]*)&quot;/g, '“$1”'); // printed quotes, display only
function inline(s, meta, notes) {
  return curly(dates(s))
    .replace(FACT_TOKEN, (m, id) => {
      const f = meta?.facts?.[id];
      if (f) return link(f.url, esc(f.value) + (notes?.length ? `<sup aria-hidden="true">${notes.indexOf(id) + 1}</sup>` : ''), 'fact') + `<span class="sr"> (${esc(f.metric)}, ${esc(f.period)}, ${esc(f.form)}${f.page ? `, page ${esc(f.page)}` : ''})</span>`;
      const src = meta?.sources?.[id];
      if (src) return link(src.url, esc(src.label.replace(/\s*\(filed.*$/, '')), 'src');
      return '<span class="removed">[unknown source]</span>';
    })
    .split(esc(REMOVED)).join(`<span class="removed" title="The AI typed this number itself, so it was removed. Check the filing.">${esc(REMOVED)}</span>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}
function prose(text, meta, notes) {
  const blocks = esc(maskUncited(text).text).split(/\n{2,}/);
  return blocks.map((b) => {
    const lines = b.split('\n').filter((l) => l.trim());
    if (lines.length && lines.every((l) => /^\s*[-*•]\s/.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*•]\s/, ''), meta, notes)}</li>`).join('')}</ul>`;
    if (lines.length && lines.every((l) => /^\s*\d+[.)]\s/.test(l))) return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)]\s/, ''), meta, notes)}</li>`).join('')}</ol>`;
    return lines.length ? `<p>${inline(lines.join('<br>'), meta, notes)}</p>` : '';
  }).join('');
}

const KEY_METRICS = ['Revenue', 'Net income', 'Diluted earnings per share', 'Cash from operations', 'Dividends declared per share', 'Total liabilities', 'Long-term debt', 'Cash and cash equivalents'];
const shortPeriod = (p) => String(p).replace(/^fiscal year ended /, 'Year to ').replace(/^quarter ended /, 'Quarter ended ');
// One fact = one tap target: value (and its year-on-year change, from the same filing) above a one-line date.
// own: the company's own name for the measure, when the row title is a general one.
const factCell = (f, ch, own) => `<a class="cell" href="${secHref(f.url)}" target="_blank" rel="noopener"><span class="v">${esc(f.value)}${ch && ch.url === f.url ? ` <span class="chg">(${esc(ch.value)})</span>` : ''}</span><span class="when">${nb(shortPeriod(f.period))}</span>${own || f.page ? `<span class="own">${esc([own && f.metric, f.page && `page ${f.page}`, ch?.period.includes('(restated)') && 'change is against the restated year before'].filter(Boolean).join(', '))}</span>` : ''}</a>`;
// Once a Malaysian company is in the table, rows need general titles: each company names its measures differently.
const MY_ROWS = [['Sales or total income', 'Revenue', ['revenue', 'operatingIncome']], ['Operating profit', 'Operating income', ['operatingProfit']], ['Profit for the year', '', ['profitYear']], ["Profit for the company's own shareholders", 'Net income', ['netProfit']],
  ['Earnings per share', 'Diluted earnings per share', ['eps']], ['Cash from operations', 'Cash from operations', ['operatingCash']], ['Dividends declared per share', 'Dividends declared per share', ['dividend']],
  ['Total assets', 'Total assets', ['totalAssets']], ['Total liabilities', 'Total liabilities', ['totalLiabilities']], ['Non-current liabilities', '', ['nonCurrentLiabilities']], ['Current liabilities', '', ['currentLiabilities']],
  ['Total equity', '', ['totalEquity']], ['Cash', 'Cash and cash equivalents', ['cash']]];
function keyNumbers(meta) {
  const cos = meta.companies || [];
  if (!cos.length) return '';
  const pick = (c, metric, kind) => c.factIds.map((id) => meta.facts[id]).find((f) => f.metric === metric && f.kind === kind && secHref(f.url));
  const many = cos.length > 1;
  const anyMy = cos.some((c) => c.my), allMy = cos.every((c) => c.my);
  const rows = (anyMy ? MY_ROWS : KEY_METRICS.map((m) => [m, m, []])).map(([title, us, keys]) => {
    let m = title;
    const cells = cos.map((c) => {
      const main = c.my ? c.factIds.map((id) => meta.facts[id]).find((f) => keys.includes(f.key) && f.kind !== 'change') : pick(c, us, 'annual') || pick(c, us, 'instant');
      if (main && allMy && !many) m = main.metric;
      return main && secHref(main.url) ? `<td>${factCell(main, pick(c, `${main.metric}, change vs prior year`, 'change'), anyMy && many)}</td>` : `<td class="none">not shown</td>`;
    });
    if (cells.every((c) => c.startsWith('<td class="none"'))) return '';
    return many ? `<tr class="label-row"><th colspan="${cos.length}">${esc(m)}</th></tr><tr>${cells.join('')}</tr>` : `<tr><th>${esc(m)}</th>${cells.join('')}</tr>`;
  }).join('');
  if (!rows) return '';
  const head = many ? `<thead><tr>${cos.map((c) => `<th class="co-head">${esc(c.ticker)}</th>`).join('')}</tr></thead>` : '';
  return `<div class="card"><h3>${many ? 'Side by side' : 'Key numbers'} (${anyMy ? (allMy ? "from the companies' reports" : 'from the filings and reports') : 'from the filings'})</h3>${anyMy && !allMy ? '<p class="notice">Different money: RM is Malaysian ringgit, $ is US dollars. Nothing is converted, so do not compare the amounts directly. 100 sen = RM 1.</p>' : ''}<table class="facts${many ? ' many' : ''}">${head}<tbody>${rows}</tbody></table><p class="note">Tap a number to open the exact filing. Brackets show the change against the year before, worked out by this site. No brackets means we do not show a change, for example after a loss or when it is over 100%.${many ? ' Financial years can end in different months, so check the date under each number.' : ''} Cash from operations is the money the day-to-day business brought in, minus what it paid out. Total liabilities is everything the company owes.${anyMy ? ' Non-current means due after more than a year.' : ''}${allMy ? '' : ' Diluted earnings per share is profit per share, counting shares that could still be issued.'}</p></div>`;
}

function usedFacts(text, meta) {
  const ids = factIds(text, meta);
  if (!ids.length) return '';
  return `<details class="card"><summary>Numbers used (${ids.length})</summary><table class="facts"><tbody>${ids.map((id, i) => {
    const f = meta.facts[id];
    return secHref(f.url) ? `<tr><th><span class="n">${i + 1}</span>${esc(f.metric)}</th><td>${factCell(f)}</td></tr>` : '';
  }).join('')}</tbody></table></details>`;
}

// The same company's chart is drawn once per chat, under the first answer that needs it.
const drawn = (text, meta) => (current?.messages || []).slice(0, current?.messages.findIndex((m) => m.meta === meta)).some((m) => m.meta?.mode !== 'compare' && !m.demo && m.meta?.companies?.[0]?.ticker === meta.companies[0].ticker && chartRows(m.meta, factIds(m.text, m.meta)));
// Revenue and profit by year, one company. Every amount links to its filing; the bars are only a drawing of them.
function chartCard(text, meta) {
  const c = chartRows(meta, factIds(text, meta));
  if (!c || drawn(text, meta)) return '';
  const name = esc(meta.companies[0].name), last = c.rows.at(-1), bank = last.rev.key === 'operatingIncome';
  const revenue = bank ? 'Total income' : esc(last.rev.metric); // two banks call it "Net income", which reads as profit
  const [part, whole] = c.unit === 'RM' ? ['sen', 'ringgit'] : [c.kept === 1 ? 'cent' : 'cents', 'dollar'];
  const amount = (f, what, year) => link(f.url, `<span class="sr">${what}, ${year}: </span>${esc(f.value)}`);
  return `<div class="chart"><h3>In the year to ${nb(last.end)}, ${name} kept ${link(last.profit.url, `${c.kept ? `about ${c.kept}` : 'less than 1'} ${part}`)} of every ${whole} of ${revenue.toLowerCase()} as profit</h3>
    <p class="key">Whole bar: ${revenue.toLowerCase()}. Dark part: profit. The ${part} are our own calculation from those two amounts, not a figure from the filing.</p>
    <ul><li class="keys" aria-hidden="true"><span></span><span></span><span>${revenue}</span><span>Profit</span></li>${c.rows.map((x) => `<li${x === last ? ' class="now"' : ''}><span class="year">${x.year}</span><span class="bar" aria-hidden="true"><i style="width:${x.width.toFixed(1)}%"><b style="width:${x.part.toFixed(1)}%"></b></i></span>${amount(x.rev, revenue, x.year)}${amount(x.profit, 'Profit', x.year)}</li>`).join('')}</ul>
    <p class="note">${bank ? `Total income is what the report calls "${esc(last.rev.metric.replace(/ \(total income\)$/, ''))}". A bank's total income is not the same as another company's revenue, so do not compare this figure with other kinds of company. ` : ''}Financial years, latest ending ${nb(last.end)}. Tap an amount to open the filing.${c.rows.some((x) => /restated/.test(x.rev.period + x.profit.period)) ? ' Some earlier amounts were restated (changed by the company in a later report).' : ''}</p></div>`;
}

function compareCards(meta) {
  let h = '';
  if (meta.how) h += `<div class="card"><h3>How to compare companies</h3><ol>${meta.how.map((s) => `<li>${curly(esc(s))}</li>`).join('')}</ol></div>`;
  for (const c of meta.companies || []) {
    if (c.my) {
      h += `<div class="card"><h3>${esc(c.name)}: risks</h3><p>This demo holds only its key figures. For its risks, read the ${link(c.filings[0].url, esc(c.filings[0].label))}.</p></div>`;
      continue;
    }
    const k = c.filings.find((f) => f.key === '10-K' && f.url);
    h += `<div class="card"><h3>${esc(c.name)}: its own risk factors</h3>${c.risks?.length
      ? `<ul>${c.risks.map((r) => `<li>${esc(r.text)}</li>`).join('')}</ul><p class="note">Headings from ${link(c.risks[0].url, 'the Risk Factors section (Item 1A) of the latest annual report')}. Up to 8 are shown, in the filing's order. The filing may list more.</p>`
      : `<p>${k ? `Read ${link(k.url, 'the Risk Factors section (Item 1A) of the latest annual report')}.` : 'No annual report found on EDGAR.'}</p>`}</div>`;
  }
  if (meta.adviser) h += `<div class="card"><h3>Questions to ask a licensed adviser</h3><ul>${meta.adviser.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>`;
  return h;
}

function filingsCard(meta) {
  const cos = (meta.companies || []).filter((c) => c.filings?.length);
  if (!cos.length) return '';
  return `<details class="card filings"><summary>${cos.every((c) => c.my) ? 'Report used' : cos.some((c) => c.my) ? 'Reports' : "Filings on SEC EDGAR (the US regulator's website)"}</summary>${cos.map((c) => `<p><strong>${esc(c.name)}</strong></p><ul>${c.filings.map((f) => f.url
    ? `<li>${link(f.url, esc(f.label))} <span class="when">${nb(f.note || `${f.form}, filed ${f.filed}`)}</span></li>`
    : `<li>${esc(f.label)}: <span class="when">${nb(f.note)}</span></li>`).join('')}</ul>`).join('')}</details>`;
}

function answerHtml(m) {
  const meta = m.meta || {};
  const names = (meta.companies || []).map((c) => c.name);
  const co = names.length ? names.join(' and ') : null; // only companies actually found
  let h = `<div class="head"><span class="pill">AI answer</span>${m.demo ? '<span class="pill demo">Demo mode</span>' : ''}</div>`;
  if (m.status && !m.done) h += `<div class="status"><span class="dot"></span>${esc(m.status)}</div>`;
  if (m.error) h += `<p class="notice error">${esc(m.error)}</p>`;
  if (m.limit) h += `<p class="notice">${esc(m.limit)} <a href="/pricing.html">See pricing</a></p>`;
  if (m.text) h += `<div class="prose">${prose(m.text, meta, meta.mode === 'compare' || m.demo ? null : factIds(m.text, meta))}</div>`;
  if (m.offer) h += `<p>${m.text ? 'Or ask this question about one company:' : 'Which company do you mean? Tap it to ask this question about it.'}</p><div class="offer">${m.offer.map((c) => `<button type="button" class="btn" data-ask="${esc(c.ticker)}">${esc(c.name)} (${esc(c.ticker)})</button>`).join('')}</div>`;
  if (m.removed?.length) h += `<p class="notice">${m.removed.length === 1 ? '1 number the AI typed without a source was' : `${m.removed.length} numbers the AI typed without a source were`} removed. Use the linked numbers only.</p>`;
  // Short disclaimer right under the answer text, before the cards, so it is seen without scrolling past the answer.
  if (m.done || m.error || m.limit) h += `<p class="disclaimer">${esc(SHORT(co, meta.companies?.some((c) => c.my)))}</p>`;
  if (meta.mode === 'compare') h += keyNumbers(meta) + compareCards(meta);
  else if (m.demo) h += keyNumbers(meta);
  else if (m.done) h += chartCard(m.text, meta) + usedFacts(m.text, meta);
  if (m.done || m.error || m.limit) h += filingsCard(meta);
  if (m.done && m.text && m.model) h += `<p class="note">Written by ${esc(m.model.replace(/^claude-([a-z])([a-z]*)-(\d+)-(\d+).*$/, (_, a, b, x, y) => `Claude ${a.toUpperCase()}${b} ${x}.${y}`))}</p>`;
  return h;
}

function renderThread() {
  const t = $('thread');
  $('top-title').textContent = (current?.title || 'Investor AI').replace(/'/g, '’'); $('top-title').classList.toggle('name', !current);
  if (!current || !current.messages.length) {
    t.innerHTML = `<div class="ai-banner"><span class="pill">AI answer</span> Answers here are written by AI from companies' published filings.</div>
      <div class="hello"><h1>Ask what a company’s own reports say</h1><p>Tap a question, then press the arrow to send it. Or type a company name or stock code (such as AAPL) in the Company box and ask your own. To compare, type up to three, with commas between them.</p>
      <div class="examples">${EXAMPLES.map(([, q, name], i) => `<button type="button" data-ex="${i}"><span class="who">${esc(name)}</span><span>${curly(esc(q))}</span></button>`).join('')}</div><dl class="after"><div><dt>US</dt><dd>US-listed companies: sales, profit, dividends, debt and risks</dd></div><div><dt>Malaysia</dt><dd>Key figures only, for Maybank, Public Bank, CIMB, Tenaga and Petronas Chemicals</dd></div><div><dt>Privacy</dt><dd>Your question is sent to Anthropic, a US AI company. Details are at the bottom of this page.</dd></div><div><dt>Sources</dt><dd>Filings are the official reports a company must publish. Key figures link to the filing or report they came from. Changes against the year before are our own calculation.</dd></div></dl></div>`;
    t.querySelectorAll('[data-ex]').forEach((b) => b.onclick = () => { const [c, q] = EXAMPLES[+b.dataset.ex]; $('company').value = c; $('question').value = q; if (matchMedia('(hover: hover)').matches) $('question').focus(); grow(); });
    return;
  }
  t.innerHTML = `<div class="ai-banner"><span class="pill">AI answer</span> Answers in this chat are written by AI from published filings.</div>` +
    current.messages.map((m, i) => m.role === 'user'
      ? `<div class="msg-user" id="m${i}">${m.company ? `<span class="co">${esc(m.company)}</span>` : ''}${curly(esc(m.text))}</div>`
      : `<div class="msg-ai" id="m${i}">${answerHtml(m)}</div>`).join('');
}

function renderChats() {
  write('sessionStorage', 'ia_current', current?.id || '');
  $('chats').innerHTML = chats.map((c) => `<li><button type="button" data-id="${esc(c.id)}" aria-current="${c.id === current?.id}">${curly(esc(c.title))}</button></li>`).join('');
  $('chats').querySelectorAll('button').forEach((b) => b.onclick = () => { current = chats.find((c) => c.id === b.dataset.id); $('company').value = current.company || ''; renderAll(); closeSide(); showQuestion(current.messages.length - 2); });
}
const renderAll = () => { renderChats(); renderThread(); };

let usage = null;
const planCompanies = (p) => Object.entries(p.used).map(([t, n]) => `${t} ${n} of ${p.questions}`).join(', ');
const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const freeLine = (u) => (u.free ? `${u.used} of ${u.limit} questions used on ${u.free}` : `0 of ${u.limit} questions used on your first company`);
async function refreshUsage() {
  try {
    const u = usage = await (await fetch('/api/usage')).json();
    const p = u.plan;
    $('usage').textContent = (u.demo ? 'Demo mode · ' : '') + (p
      ? `Demo plan: ${Object.keys(p.used).length} of ${p.companies} companies${planCompanies(p) && ` (${planCompanies(p)})`}, until ${day(p.until)}`
      : `Free: ${freeLine(u)}`);
  } catch { /* offline: leave the line empty */ }
}

// ── Sending ──
async function send(company, question) {
  if (busy) return;
  if (!current) {
    current = { id: String(Date.now()), title: question.slice(0, 60), company, messages: [] };
    chats.unshift(current);
  }
  const chat = current; // the visitor may open another chat before this answer ends
  chat.company = company;
  const history = chat.messages.filter((m) => m.text && !m.error).slice(-4).map((m) => ({ role: m.role, text: m.text }));
  chat.messages.push({ role: 'user', text: question, company });
  const a = { role: 'assistant', text: '', status: 'Starting…', company };
  chat.messages.push(a);
  const idx = chat.messages.length - 1;
  save(); // a reload while waiting keeps the question
  busy = true; $('send').setAttribute('aria-disabled', true); // still tappable, so a tap can say "wait"
  renderAll(); showQuestion(idx - 1);
  const start = scroller.scrollTop;
  const paint = () => { const el = $('m' + idx); if (el && current === chat) el.innerHTML = answerHtml(a); };
  try {
    const res = await fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' }, body: JSON.stringify({ companies: company, question, history }) });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      if (e.limit) a.limit = e.error; else a.error = e.error || 'Something went wrong. Try again.';
    } else {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.t === 'status') { a.status = ev.v; if (ev.model) a.model = ev.model; }
          else if (ev.t === 'meta') a.meta = ev;
          else if (ev.t === 'offer') a.offer = ev.v;
          else if (ev.t === 'text') a.text += ev.v;
          else if (ev.t === 'limit') a.limit = ev.v;
          else if (ev.t === 'error') a.error = ev.v;
          else if (ev.t === 'done') { a.done = true; a.demo = ev.demo; a.removed = maskUncited(a.text).removed; if (ev.model) a.model = ev.model; }
          paint();
        }
      }
      if (!a.done && !a.error && !a.limit) a.error = 'The answer stopped early. Try again.';
    }
  } catch {
    a.error = 'Could not reach the server. Check your connection and try again.';
  }
  if ((a.error || a.limit) && !q.value && current === chat) { q.value = question; grow(); } // nothing to retype
  a.done = true; delete a.status;
  busy = false; $('send').removeAttribute('aria-disabled');
  save(); refreshUsage();
  if (current !== chat) { renderChats(); return; }
  const at = scroller.scrollTop;
  renderAll();
  if (Math.abs(at - start) < 2) showQuestion(idx - 1); else scroller.scrollTop = at; // already reading further down: stay there
}

// Like a chat app: the question sits at the top of the view and the answer grows below it.
const scroller = $('scroll');
function showQuestion(i) {
  const el = $('m' + i);
  if (el) scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
}

// ── Composer and menus ──
const q = $('question');
function grow() {
  const max = window.innerHeight * 0.4;
  q.style.height = 'auto';
  q.style.height = Math.min(q.scrollHeight, max) + 'px';
  q.style.overflowY = q.scrollHeight > max ? 'auto' : 'hidden'; // no scrollbar until it is needed
}
q.addEventListener('input', grow);
q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(hover: hover)').matches) { e.preventDefault(); $('composer').requestSubmit(); } });
$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  hidePop();
  const text = q.value.trim();
  if (!text) { q.focus(); return; }
  if (busy) { toast('Wait for this answer to finish first.'); return; }
  q.value = ''; grow();
  if (!matchMedia('(hover: hover)').matches) q.blur(); // put the phone keyboard away so the answer is visible
  send($('company').value.trim(), text);
});

// ── Company suggestions (combobox). Only the part after the last comma is completed, so "AAPL, mic" works. ──
const co = $('company'), coList = $('co-list');
let coTimer, coAsk = 0, coRows = [], coOn = -1;
const coCut = () => co.value.lastIndexOf(',') + 1;
function hidePop() {
  clearTimeout(coTimer); coAsk++; // a reply still on its way is now stale
  coRows = []; coOn = -1; coList.hidden = true; coList.innerHTML = ''; $('co-msg').textContent = '';
  co.setAttribute('aria-expanded', 'false'); co.removeAttribute('aria-activedescendant');
}
function markRow(i) {
  coOn = i;
  [...coList.children].forEach((li, n) => { li.setAttribute('aria-selected', n === i); if (n === i) li.scrollIntoView({ block: 'nearest' }); });
  if (i < 0) co.removeAttribute('aria-activedescendant'); else co.setAttribute('aria-activedescendant', 'co-' + i);
}
function pickRow(i) {
  const cut = coCut();
  co.value = (cut ? co.value.slice(0, cut) + ' ' : '') + coRows[i].ticker;
  hidePop();
  q.focus();
}
async function suggest(term) {
  const mine = ++coAsk;
  let rows = null, note = '';
  try {
    const res = await fetch('/api/companies?q=' + encodeURIComponent(term));
    if (res.ok) ({ companies: rows, note } = await res.json());
  } catch { /* shown below as "not working" */ }
  if (mine !== coAsk) return;
  hidePop();
  if (!rows) { $('co-msg').textContent = 'Company search is not working right now. You can still type a stock code, for example AAPL.'; return; }
  if (!rows.length) { $('co-msg').textContent = note || `No company found for "${term}". This demo has US-listed companies and 5 Malaysian ones. Try the stock code, for example AAPL, or a shorter name.`; return; }
  coRows = rows;
  coList.innerHTML = rows.map((c, i) => `<li role="option" id="co-${i}" aria-selected="false"><strong>${esc(c.ticker)}</strong> ${esc(c.name)}</li>`).join('');
  coList.style.maxHeight = Math.min(innerHeight / 2, $('composer').getBoundingClientRect().top - (window.visualViewport?.offsetTop || 0) - 8) + 'px'; // never past the top of a short screen
  coList.hidden = false; co.setAttribute('aria-expanded', 'true');
}
co.addEventListener('input', () => {
  const term = co.value.slice(coCut()).trim();
  if (!term) { hidePop(); return; }
  clearTimeout(coTimer); coAsk++;
  coTimer = setTimeout(suggest, 200, term);
});
co.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Escape') { hidePop(); return; }
  if (e.key === 'Enter' && coOn < 0) { e.preventDefault(); hidePop(); q.focus(); return; } // "Next" on a phone: go to the question, don't send
  if (!coRows.length) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); markRow((coOn + 1) % coRows.length); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); markRow((coOn < 1 ? coRows.length : coOn) - 1); }
  else if (e.key === 'Enter' && coOn >= 0) { e.preventDefault(); pickRow(coOn); }
});
co.addEventListener('focus', () => co.select()); // typing replaces the last company
co.addEventListener('blur', () => { hidePop(); grow(); }); // the box narrows again, so the question may need fewer lines
co.addEventListener('focus', grow);
coList.addEventListener('mousedown', (e) => e.preventDefault()); // keep the focus (and the list) until the click lands
coList.addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) pickRow([...coList.children].indexOf(li)); });

// "Which company do you mean?" buttons: the same question again, now with that company.
$('thread').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ask]');
  if (!b) return;
  if (busy) { toast('Wait for this answer to finish first.'); return; }
  const i = +b.closest('.msg-ai').id.slice(1);
  co.value = b.dataset.ask;
  send(b.dataset.ask, current.messages[i - 1].text);
});

$('delete-chats').onclick = () => {
  if (busy) { toast('Wait for this answer to finish first.'); return; }
  if (!chats.length) { toast('There are no saved chats.'); return; }
  if (!confirm('Delete all chats saved in this browser? This cannot be undone. It does not delete messages already sent to Anthropic.')) return;
  chats = []; save(); newChat(); toast('Chats deleted from this browser.');
};

function newChat() { hidePop(); current = null; $('company').value = ''; renderAll(); scroller.scrollTop = 0; closeSide(); if (matchMedia('(hover: hover)').matches) q.focus(); } // on a phone, focus would open the keyboard over the page
$('new-chat').onclick = newChat;
document.querySelector('.brand').onclick = (e) => { e.preventDefault(); newChat(); };
$('new-chat-top').onclick = newChat;
const side = $('side'), scrim = $('scrim');
const mainEl = document.querySelector('.main');
function setSide(open) {
  if (side.classList.contains('open') === open) return;
  side.classList.toggle('open', open); scrim.hidden = !open; mainEl.inert = open;
  $('open-side').setAttribute('aria-expanded', open);
  $(open ? 'close-side' : 'open-side').focus();
}
// The open menu is a history step, so the phone's Back button closes it.
function closeSide() { setSide(false); if (history.state?.side) history.back(); }
$('open-side').onclick = () => { history.pushState({ side: 1 }, ''); setSide(true); };
// Leaving from the open menu: replace its history step, so Back returns to the chat with the menu closed.
document.querySelector('.side-link').onclick = (e) => { if (side.classList.contains('open')) { e.preventDefault(); setSide(false); location.replace(e.currentTarget.href); } };
addEventListener('popstate', () => setSide(!!history.state?.side));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && side.classList.contains('open')) closeSide(); });
if (history.state?.side) history.replaceState(null, '');
$('close-side').onclick = closeSide;
scrim.onclick = closeSide;

let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 3500); }

// ── Demo sign-in: a flag in this browser. No sign-in service is contacted. ──
const dlg = $('signin');
let demoUser = read('localStorage', 'ia_demo_user') === '1';
const signedIn = () => demoUser;
function renderSignin() {
  const on = signedIn();
  $('google-label').textContent = on ? 'Demo visitor' : 'Continue with Google';
  $('signin-out').hidden = on; $('signin-in').hidden = !on;
  dlg.setAttribute('aria-labelledby', on ? 'account-title' : 'signin-title');
  const p = usage?.plan;
  const rows = [
    ['Plan', p ? `Demo plan, until ${day(p.until)}` : 'Free, 1 company'],
    ['Questions used', !usage ? 'Not available right now' : p ? planCompanies(p) || 'None yet' : freeLine(usage)],
    ['Chats saved in this browser', Math.min(chats.length, 50)],
  ];
  $('account').innerHTML = rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
}
$('google').onclick = () => { renderSignin(); closeSide(); dlg.showModal(); refreshUsage().then(renderSignin); };
$('signin-go').onclick = () => { demoUser = true; write('localStorage', 'ia_demo_user', '1'); renderSignin(); $('account-title').focus(); };
$('signin-end').onclick = () => { demoUser = false; write('localStorage', 'ia_demo_user', ''); renderSignin(); dlg.close(); toast('Signed out of the demo.'); };
dlg.querySelectorAll('[data-close]').forEach((b) => b.onclick = () => dlg.close());

if (current) $('company').value = current.company || '';
renderAll();
if (current) showQuestion(current.messages.length - 2);
renderSignin();
addEventListener('pageshow', refreshUsage); // also when coming back from the pricing page
