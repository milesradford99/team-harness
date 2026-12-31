// Swiping a row: to the left for later, to the right for "Got it"; it springs back if it did not get halfway.
const [START, FULL, MAX, BACK_MS] = [10, 84, 140, 180];

export function swipes(able: () => boolean, done: (id: string, way: 'left' | 'right') => void) {
  let g: { row: HTMLElement; x: number; y: number; dx: number; on: boolean } | undefined;
  let slid = false;
  const face = (row: HTMLElement) => row.querySelector('.t') as HTMLElement;
  document.addEventListener('pointerdown', (e) => {
    slid = false;
    const row = (e.target as Element).closest<HTMLElement>('.sw');
    g = row && able() ? { row, x: e.clientX, y: e.clientY, dx: 0, on: false } : undefined;
  });
  document.addEventListener('pointermove', (e) => {
    if (!g) return;
    const dx = e.clientX - g.x;
    if (!g.on) {
      if (Math.abs(dx) < START || Math.abs(dx) < Math.abs(e.clientY - g.y)) return;
      g.on = true;
      g.row.classList.add('mv', 'drag');
    }
    g.dx = Math.max(-MAX, Math.min(MAX, dx));
    face(g.row).style.transform = `translateX(${g.dx}px)`;
  });
  const end = (e: PointerEvent) => {
    const was = g;
    g = undefined;
    if (!was?.on) return;
    slid = true;
    was.row.classList.remove('drag');
    face(was.row).style.transform = '';
    setTimeout(() => was.row.classList.remove('mv'), BACK_MS);
    if (e.type === 'pointerup' && Math.abs(was.dx) >= FULL)
      done(was.row.dataset.row ?? '', was.dx < 0 ? 'left' : 'right');
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  return {
    /** Being swiped, so do not redraw yet. */
    busy: () => !!g?.on,
    /** The end of a swipe also counts as a click, which is not wanted. */
    ate: () => {
      const was = slid;
      slid = false;
      return was;
    },
  };
}
