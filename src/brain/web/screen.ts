// A browser script for the login screen (D-93): keeps showing the latest picture and sends clicks, drags, scrolling,
// keys and pasted text back. Put into the page together with client.ts.
/** The time between two inputs is sent too: slider checks look at how it was dragged. */
export const SCREEN = `
const KEYS = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
function watch(el) {
  let steps = [], last = performance.now(), sending = false;
  const send = async () => {
    if (sending || !steps.length) return;
    sending = true;
    // The server takes at most 256 KB at a time; a few hundred steps are enough.
    const body = new URLSearchParams({ key: el.dataset.key, steps: JSON.stringify(steps.splice(0, 300)) });
    try { await fetch(el.dataset.input, { method: 'POST', body, redirect: 'manual' }); } catch { gone(); }
    sending = false;
    send();
  };
  const add = (step) => {
    const now = performance.now();
    steps.push({ ...step, w: Math.round(now - last) });
    last = now;
    send();
  };
  const at = (e) => {
    const r = el.getBoundingClientRect();
    const part = (v, from, size) => Math.min(1, Math.max(0, Number(((v - from) / size).toFixed(4))));
    return { x: part(e.clientX, r.left, r.width), y: part(e.clientY, r.top, r.height) };
  };
  el.addEventListener('pointerdown', (e) => { if (e.button) return; e.preventDefault(); el.focus({ preventScroll: true }); el.setPointerCapture(e.pointerId); add({ k: 'down', ...at(e) }); });
  el.addEventListener('pointermove', (e) => add({ k: 'move', ...at(e), n: e.buttons & 1 }));
  el.addEventListener('pointerup', (e) => { if (!e.button) add({ k: 'up', ...at(e) }); });
  el.addEventListener('wheel', (e) => { e.preventDefault(); add({ k: 'wheel', ...at(e), d: e.deltaY }); }, { passive: false });
  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (KEYS[e.key]) add({ k: 'key', key: e.key, code: e.code, n: KEYS[e.key], m: e.shiftKey ? 8 : 0 });
    else if (e.key.length === 1) add({ k: 'text', text: e.key });
    else return;
    e.preventDefault();
  });
  el.addEventListener('paste', (e) => { e.preventDefault(); add({ k: 'text', text: e.clipboardData.getData('text') }); });
  const look = async () => {
    if (!el.isConnected) return;
    try {
      const text = await (await fetch(el.dataset.screen)).text();
      const src = /^<img[^>]* src="([^"]+)"/.exec(text)?.[1];
      const img = el.querySelector('img');
      // Only replaces the contents of the image, so the screen does not flicker.
      if (src && img) img.src = src;
      else el.innerHTML = text;
      if (!src) return;
      if (/ data-moved>$/.test(text)) document.querySelector('[action="do/site-check"] .btn')?.click();
    } catch { return gone(); }
    setTimeout(look, 300);
  };
  look();
}`;
