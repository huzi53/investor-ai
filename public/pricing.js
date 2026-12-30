// Pricing page: the demo checkout. The server keeps the plan (a cookie this page cannot read); nothing is paid.
const $ = (id) => document.getElementById(id);
const dlg = $('checkout');
const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const FAILED = 'The demo plan could not be changed. Check your connection and try again.';
const read = async (res) => { if (!res.ok) throw new Error(String(res.status)); return (await res.json()).plan; };

function say(text) { $('plan-state').textContent = text; $('plan-state').hidden = !text; }
function show(plan, note = '') {
  $('buy').hidden = !!plan; $('plan-chat').hidden = $('plan-end').hidden = !plan;
  if (!plan) { say(note); return; }
  const used = Object.entries(plan.used);
  say(`Demo plan is on until ${day(plan.until)}. ${used.length} of ${plan.companies} companies used${used.length ? ': ' + used.map(([t, n]) => `${t} ${n} of ${plan.questions} questions`).join(', ') : ''}.`);
}

$('free-chat').onclick = () => { try { sessionStorage.removeItem('ia_current'); } catch { /* storage blocked: nothing to forget */ } }; // a new chat, not the last one
$('buy').onclick = () => { $('order').hidden = false; $('paid').hidden = true; $('pay-error').hidden = true; dlg.setAttribute('aria-labelledby', 'checkout-title'); dlg.showModal(); };
$('pay').onclick = async () => {
  $('pay').disabled = true; $('pay-error').hidden = true;
  try {
    const plan = await read(await fetch('/api/plan', { method: 'POST' }));
    show(plan);
    $('paid-text').textContent = `Your demo plan is on: ${plan.companies} companies, ${plan.questions} questions each, until ${day(plan.until)}.`;
    $('order').hidden = true; $('paid').hidden = false; dlg.setAttribute('aria-labelledby', 'paid-title'); $('paid-title').focus();
  } catch { $('pay-error').textContent = FAILED; $('pay-error').hidden = false; }
  $('pay').disabled = false;
};
$('plan-end').onclick = async () => {
  if (!confirm('End the demo plan? You go back to the free company.')) return;
  try { show(await read(await fetch('/api/plan', { method: 'DELETE' })), 'Demo plan ended. You are back on the free company.'); $('buy').focus(); } catch { say(FAILED); }
};
dlg.querySelectorAll('[data-close]').forEach((b) => b.onclick = () => dlg.close());
addEventListener('pageshow', async () => { try { show(await read(await fetch('/api/usage'))); } catch { /* offline: the page still shows the prices */ } });
