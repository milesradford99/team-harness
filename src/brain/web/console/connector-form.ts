// The page for connecting a vendor (D-79): the preparation steps, limits and fields all come from the declaration;
// nothing is written for one vendor.
import type { Connector, ConnectorField } from '../../../contracts/index.ts';
import { tr } from '../../../lang/index.ts';
import type { Screen } from '../context.ts';
import { type Html, html, type Part, trHtml } from '../html.ts';
import { alert, button, field, form, out, select } from '../ui.ts';
import { titleOf } from './catalog.ts';
import { block, pad } from './parts.ts';

/** What is in backticks is shown as code. */
export const rich = (text: string): Part[] => text.split('`').map((s, i) => (i % 2 ? html`<code>${s}</code>` : s));

const KEPT = tr`Only kept on this machine and never handed to agents. Leave it empty to use the saved credential`;

/** loose: there is another way to fill it in, so the server checks an empty one. */
export function input(x: ConnectorField, id: string, keep: Record<string, string>, loose = false): Html {
  if (x.options) return select(id, x.label, x.options, keep[id]);
  const hint = x.hint ?? (x.secret ? KEPT : undefined);
  return field(id, x.label, {
    ...(x.secret ? { secret: true } : { value: keep[id], required: !x.optional && !loose }),
    ...(x.example ? { placeholder: x.example } : {}),
    ...(hint ? { hint } : {}),
  });
}

export interface ConnectorForm {
  act: string;
  id: string;
  fields: Part;
  /** The choice at the top if there are several ways to connect. */
  ways?: Html;
  /** Signing in: the preparation steps are replaced and the button goes to the sign-in. */
  login?: boolean;
}

export function connectorPage(c: Connector, o: ConnectorForm): Screen {
  const title = titleOf(c);
  const { prepare } = (o.login && c.login) || c;
  // The sentence about signing in is an addition; the original limits still apply.
  const cautions = [c.caution, o.login ? c.login?.caution : undefined].filter((x) => x !== undefined);
  const site = !o.login && c.site ? [trHtml`Open ${out(c.site, tr`the administration page of ${c.vendor}`)}.`] : [];
  const steps = [...site, ...prepare.map(rich)];
  return {
    title: tr`Add${/^[A-Z]/.test(title) ? ' ' : ''}${title}`,
    at: 'connections',
    up: ['connections/add', tr`Add a tool`],
    lead: c.about,
    body: html`${cautions.map((x) => alert('warn', x))}${block(
      pad(
        o.ways ?? '',
        form(
          o.act,
          o.login ? tr`Connecting` : tr`Verifying`,
          html`<input type="hidden" name="use" value="${o.id}">
<ol class="steps">${steps.map((s) => html`<li>${s}</li>`)}<li>${o.fields}</li></ol><div class="end">${button(o.login ? tr`Next` : tr`Save and verify`)}</div>`,
        ),
      ),
    )}`,
  };
}
