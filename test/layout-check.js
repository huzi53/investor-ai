// CHECKS 7 + 14: paste into the browser console (or run with a browser tool) on a chat that has an answer.
// Returns the measurements; every "true" field must be true, minCellH >= 44, minDateFont >= 13, tinyText 0.
(() => {
  const R = (el) => el.getBoundingClientRect();
  const header = R(document.querySelector('.topbar')), comp = R(document.getElementById('composer')), sc = R(document.getElementById('scroll'));
  const q = R([...document.querySelectorAll('.msg-user')].at(-1)), disc = R([...document.querySelectorAll('.msg-ai .disclaimer')].at(-1));
  const note = document.querySelector('.composer-note');
  const cells = [...document.querySelectorAll('a.cell')], dates = [...document.querySelectorAll('a.cell .when')];
  const ta = document.getElementById('question');
  const covered = ['send', 'company', 'question'].every((id) => { const el = document.getElementById(id), r = R(el); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return top === el || el.contains(top); });
  return {
    noSidewaysScroll: document.documentElement.scrollWidth <= innerWidth,
    buttonsUncovered: covered,
    questionVisible: q.top >= header.bottom && q.bottom <= comp.top,
    disclaimerInView: disc.top >= sc.top && disc.bottom <= sc.bottom,
    noteOneLine: R(note).height <= (parseFloat(getComputedStyle(note).lineHeight) || 20) * 1.3,
    scrollerBetweenHeaderAndComposer: sc.top >= header.bottom - 1 && sc.bottom <= comp.top + 1,
    datesOneLine: dates.every((d) => R(d).height < 24),
    noComposerScrollbar: !(ta.scrollHeight > ta.clientHeight && getComputedStyle(ta).overflowY !== 'hidden'),
    minCellH: Math.round(Math.min(...cells.map((c) => R(c).height))),
    minDateFont: Math.min(...dates.map((d) => parseFloat(getComputedStyle(d).fontSize))),
    tinyText: [...document.querySelectorAll('.when, .note, .disclaimer, .composer-note')].filter((e) => e.offsetParent && parseFloat(getComputedStyle(e).fontSize) < 12.5).length,
    companyName: [...document.querySelectorAll('.msg-ai .disclaimer')].at(-1).textContent.match(/from (.*?)'s? SEC/)?.[1],
  };
})()
