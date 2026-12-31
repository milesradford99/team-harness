// Choosing the context window (D-106), next to the thinking effort. By default it is at most 400K; a smaller one is not
// enlarged (executor/context-window.ts).

import { language, tr } from '../../lang/index.ts';
import type { Form } from './context.ts';
import { type Html, html } from './html.ts';
import { select } from './ui.ts';

const short = new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 4 });

/** Written for people, for example 400K. */
export const windowName = (n: number | string) => short.format(Number(n)).replace(/(\d)(\p{Script=Han})/u, '$1 $2');
export const SIZES = ['200000', '400000', '1000000'];

export function windowSelect(now: number | string | undefined): Html {
  const chosen = now ? String(now) : '';
  // Another size from the configuration file always stays, or saving again would quietly change it.
  const sizes = !chosen || SIZES.includes(chosen) ? SIZES : [chosen, ...SIZES];
  const options = sizes.map((n): [string, string] => [n, `${windowName(n)} token`]);
  return html`${select('context', tr`Context window`, [['', tr`Default, at most 400K tokens`], ...options], chosen)}<p class="soft small">${tr`When the conversation gets close to this length, the agent automatically compacts the earlier part. A larger window remembers more and uses more quota. It cannot exceed the limit of the model.`}</p>`;
}

/** The one chosen in the form; empty is the default. The range is checked when reading the configuration. */
export function windowIn(f: Form): { context?: number } {
  const asked = Number(f.get('context'));
  return asked ? { context: asked } : {};
}
