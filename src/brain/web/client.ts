// A small script that runs in the browser. The pages work without it; with it, buttons do not flicker, show what is
// happening, pages continue once something outside is done, and text can be copied with one click.
// Forms are submitted from the page and the server always returns a whole page (or a small part); this only replaces
// content and never builds any itself.
import { tr } from '../../lang/index.ts';
import { SCREEN } from './screen.ts';

export const CLIENT = `(() => {
document.documentElement.classList.add('js');
const all = (s, r = document) => [...r.querySelectorAll(s)];
let timers = [];
let ticks = [];

function gone() {
  if (all('.gone').length) return;
  const p = document.createElement('p');
  p.className = 'gone';
  p.setAttribute('role', 'alert');
  p.textContent = ${JSON.stringify(tr`Disconnected: team-harness in the terminal has exited. Run team-harness again; your progress is saved.`)};
  document.body.append(p);
}

const titles = () => all('main h2');
/** The heading closest to the top of the window, and where it is now. */
function near() {
  const [h] = titles().map((t) => ({ text: t.textContent, at: t.getBoundingClientRect().top })).sort((a, b) => Math.abs(a.at) - Math.abs(b.at));
  return h;
}

async function show(res) {
  const next = new DOMParser().parseFromString(await res.text(), 'text/html');
  const moved = new URL(res.url).pathname !== location.pathname;
  const [top, held] = [scrollY, near()];
  // Still the same page: parts to be read again keep their old content until the new one is there, so the page keeps its
  // height and does not jump.
  if (!moved) for (const el of all('[data-load]', next)) {
    const old = all('[data-load]').find((x) => x.dataset.load === el.dataset.load);
    if (old) { el.innerHTML = old.innerHTML; el.inert = true; }
  }
  history[moved ? 'pushState' : 'replaceState'](null, '', res.url);
  document.title = next.title;
  if (!moved) for (const d of all('details[id][open]')) next.getElementById(d.id)?.setAttribute('open', '');
  // The admin console opens after the setup wizard; the two have different styles.
  document.querySelector('style').textContent = next.querySelector('style').textContent;
  document.body.replaceWith(next.body);
  scrollTo(0, moved ? 0 : top);
  // A notice added or removed above must not move what is being looked at; it sticks to the top of the window, so there is
  // no need to scroll back.
  const same = !moved && top > 0 && held && titles().find((t) => t.textContent === held.text);
  if (same) scrollBy(0, same.getBoundingClientRect().top - held.at);
  if (!moved && scrollY > 0) document.querySelector('main > .say')?.classList.add('float');
  const h = document.querySelector('.say') || document.querySelector('h1');
  if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  wire();
}

${SCREEN}

/** A menu is open or a form is being filled in: replacing the page now would lose it. */
const filling = () => !!document.querySelector('.menu-box:popover-open, main details[open] form, main :is(input, select, textarea):focus');

const visit = (url) => fetch(url).then(show).catch(gone);

function wire() {
  timers.forEach(clearInterval);
  timers = [];
  ticks = [];
  all('[data-screen]').forEach(watch);
  count();
  // A part that appears twice on the page is read only once.
  const loads = {};
  for (const el of all('[data-load]')) {
    const load = (loads[el.dataset.load] ??= fetch(el.dataset.load).then((r) => r.text()));
    load.then((body) => { el.innerHTML = body; el.inert = false; sift(); }).catch(gone);
  }
  for (const el of all('[data-poll]')) {
    let last = '';
    // The service is gone for a few seconds while the version changes; wait for it.
    let patience = Number(el.dataset.patience || 0);
    let asking = false;
    const tick = async () => {
      // One question at a time, and none for a tab nobody looks at: an answer may take longer than the interval.
      if (asking || document.hidden || (el.dataset.quiet !== undefined && filling())) return;
      asking = true;
      try {
        const r = await fetch(el.dataset.poll);
        const to = r.headers.get('x-done');
        if (to) {
          timers.forEach(clearInterval);
          // It may be another version with another script, so the whole page is opened again.
          if (el.dataset.patience) return location.assign(new URL(to, document.baseURI));
          return visit(to);
        }
        const text = await r.text();
        if (text !== last && (last || !el.contains(document.activeElement))) {
          // What was expanded stays expanded with the new content.
          const open = new Map(all('details[id]', el).map((d) => [d.id, d.open]));
          el.innerHTML = text;
          for (const d of all('details[id]', el)) if (open.has(d.id)) d.open = open.get(d.id);
        }
        last = text;
      } catch { if (patience-- <= 0) gone(); } finally { asking = false; }
    };
    tick();
    ticks.push(tick);
    timers.push(setInterval(tick, Number(el.dataset.every || 2000)));
  }
}

/** A menu sits next to its button and moves left or up if it does not fit; content that has to be asked for is only asked for once opened. */
const opener = (box) => document.querySelector('[popovertarget="' + box.id + '"]');
function place(box) {
  const [by, m] = [opener(box).getBoundingClientRect(), box.getBoundingClientRect()];
  const below = by.bottom + 4 + m.height <= innerHeight || by.top < m.height;
  box.style.inset = 'auto';
  box.style.left = Math.max(8, Math.min(by.left, document.documentElement.clientWidth - m.width - 8)) + scrollX + 'px';
  box.style.top = (below ? by.bottom + 4 : by.top - 4 - m.height) + scrollY + 'px';
}
addEventListener('toggle', async (e) => {
  const box = e.target;
  if (!box.matches('.menu-box') || e.newState !== 'open') return;
  place(box);
  box.querySelector('[name=title]')?.select();
  for (const el of all('[data-open]', box)) {
    const from = el.dataset.open;
    delete el.dataset.open;
    try { el.innerHTML = await (await fetch(from)).text(); } catch { gone(); }
    if (box.matches(':popover-open')) place(box);
  }
}, true);

addEventListener('submit', async (e) => {
  const form = e.target;
  if (!form.matches('[data-live]')) return;
  e.preventDefault();
  const body = new URLSearchParams(new FormData(form, e.submitter));
  const button = e.submitter || form.querySelector('.btn');
  all('button', form).forEach((b) => { b.disabled = true; });
  if (button) { button.classList.add('busy'); button.lastChild.textContent = form.dataset.busy || ${JSON.stringify(tr`Working on it`)}; }
  // Chosen in a menu: closes it, and the button that opened it says what is happening.
  const box = form.closest('.menu-box');
  if (box) {
    const by = opener(box);
    by.classList.add('busy');
    by.disabled = true;
    if (by.textContent) by.firstElementChild.textContent = form.dataset.busy;
    box.hidePopover();
  }
  try { await show(await fetch(form.action, { method: 'POST', body })); } catch { gone(); }
});

addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = ${JSON.stringify(tr`Copied`)}; setTimeout(() => { b.textContent = ${JSON.stringify(tr`Copy`)}; }, 2000); }
  catch { b.textContent = ${JSON.stringify(tr`Cannot copy; select it by hand`)}; }
});

/** Filters by what is in the search box; a new list is filtered again. */
function sift() {
  for (const box of all('[data-filter]')) {
    const want = box.value.trim().toLowerCase();
    for (const li of all(box.dataset.filter)) li.hidden = !li.textContent.toLowerCase().includes(want);
  }
}
addEventListener('input', (e) => { if (e.target.dataset.filter) sift(); });

/** How many are selected in the list of bots. */
function count() {
  const boxes = all('[name=pick][form]');
  const n = boxes.filter((b) => b.checked).length;
  for (const el of all('[data-count]')) el.textContent = n;
  for (const el of all('[data-all]')) { el.checked = n > 0 && n === boxes.length; el.indeterminate = n > 0 && n < boxes.length; }
}

/** Lists what the form will do before saving, written by the server; after several quick clicks only the last answer counts. */
async function preview(form) {
  const el = form?.querySelector('[data-preview]');
  if (!el) return;
  const asked = (el.asked = {});
  try {
    const text = await (await fetch(el.dataset.preview + '?' + new URLSearchParams(new FormData(form)))).text();
    if (el.asked === asked) el.innerHTML = text;
  } catch { gone(); }
}

addEventListener('change', (e) => {
  preview(e.target.form);
  const picked = e.target.form;
  if (picked?.matches('.picked')) {
    if (e.target.matches('[data-all]')) for (const b of all('[name=pick][form]')) b.checked = e.target.checked;
    count();
    // Something is being changed below: the bots listed there follow.
    if (picked.dataset.now) visit('bots?' + new URLSearchParams(new FormData(picked)) + '&' + picked.dataset.now);
    return;
  }
  const form = e.target.closest('[data-auto]');
  if (form) visit(form.action + '?' + new URLSearchParams([...new FormData(form)].filter(([, v]) => v)));
});

addEventListener('popstate', () => visit(location.href));
document.addEventListener('visibilitychange', () => { for (const tick of ticks) tick(); });
wire();
})();`;
