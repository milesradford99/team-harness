// Whether the running service uses changed settings (D-109): waits for it to switch before answering, says why if it
// did not, and reminds on every page until it has.

import { sentences, tr } from '../../lang/index.ts';
import { type Applied, applyAgain, readApplied, settledApply } from '../applied.ts';
import type { Act, Reply, Web } from './context.ts';
import { turnsOf } from './data.ts';
import type { Html } from './html.ts';
import { finished } from './layout.ts';
import { restartNote } from './running.ts';
import { alert, press } from './ui.ts';

/**
 * Changing the app of the first bot waits for the new long-lived connection, changing the Harness repository for
 * fetching it; usually a few seconds.
 */
const WAIT_MS = 15_000;

const APPLYING = tr`The changes are being applied and take effect shortly.`;
const unmet = (why: string) =>
  tr`The changes were saved but could not be applied, so the service still runs with the previous settings: ${why.replace(/[。.]$/, '')}.`;

/**
 * In the admin console every page says so at the top while it is not applied (applyNote), so it is not repeated; the
 * setup wizard has no such line and says it here.
 */
function told(w: Web, now: Applied): Pick<Reply, 'good' | 'bad'> {
  const done = finished(w);
  if (now.state === 'off') return done ? { good: tr`This takes effect when the service starts.` } : {};
  if (now.state === 'ok') {
    const busy = turnsOf(w, { status: ['running'], limit: 1 }).length > 0;
    return { good: tr`The changes are in effect${busy ? tr`; running tasks still use the previous settings` : ''}.` };
  }
  if (done) return {};
  if (now.state === 'failed') return { bad: unmet(now.why) };
  return { good: now.state === 'restart' ? tr`${now.why}. This takes effect after the service restarts.` : APPLYING };
}

/** If this action changed settings the service uses, waits for it to switch and adds the outcome. */
export async function settleReply(w: Web, reply: Reply): Promise<Reply> {
  if (!w.applying) return reply;
  w.applying = false;
  if (reply.bad) return reply;
  const now = await settledApply(w.state, WAIT_MS);
  const { good, bad } = told(w, now);
  const { good: said = '', ...rest } = reply;
  if (now.state === 'failed') return { ...rest, ...(bad ? { bad } : {}) };
  return { ...rest, good: sentences(said, good) };
}

/** Reminds on every page of changes that are not in effect yet. */
export function applyNote(w: Web): Html | undefined {
  const now = readApplied(w.state);
  if (now.state === 'pending') return alert('warn', APPLYING);
  if (now.state === 'restart') return restartNote(w, tr`${now.why}. This takes effect after the service restarts.`);
  if (now.state !== 'failed') return undefined;
  return alert('bad', unmet(now.why), press('apply', tr`Retry`, { busy: tr`Retrying`, kind: 'mini' }));
}

export const applyActs: Record<string, Act> = {
  apply: (w) => {
    applyAgain(w.state.db);
    w.applying = true;
    return {};
  },
};
