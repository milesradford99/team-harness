// The menu of the admin console (D-64): every page belongs to exactly one place in the menu on the left.
// It guards against adding a page and forgetting the menu, or having two entries for one page.
import { GROUPS } from '../../src/brain/web/console/nav.ts';
import { read } from './lib.ts';

const ROUTES = 'src/brain/web/routes.ts';
/** Not in the menu: reachable from every page. */
const LOOSE = new Set(['search']);

/** The addresses in one "address to page" table of routes.ts. */
function pagesIn(table: string): string[] {
  const body = new RegExp(`const ${table}: Record<string, View> = \\{\\n([\\s\\S]*?)\\n\\};`).exec(read(ROUTES))?.[1];
  return [...(body ?? '').matchAll(/^ {2}'?([\w-]*)'?: /gm)].map((m) => m[1] ?? '');
}

export function checkNav(fail: (msg: string) => void) {
  const placed = GROUPS.flatMap((g) => g.items).flatMap((i) => [i.path, ...(i.inside ?? [])]);
  const pages = [...pagesIn('CONSOLE'), ...pagesIn('GUIDE').map((p) => `guide/${p}`)];
  if (!pages.includes('') || !pages.some((p) => p.startsWith('guide/')))
    fail(`${ROUTES}: the tables CONSOLE and GUIDE were not found; scripts/governance/nav.ts has to change too`);
  for (const p of pages) {
    const n = placed.filter((x) => x === p).length;
    if (LOOSE.has(p) ? n > 0 : n !== 1)
      fail(`${ROUTES}: the page "${p}" should be in exactly one place in console/nav.ts, and is in ${n}`);
  }
}
