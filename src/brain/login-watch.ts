// A task whose model requests were interrupted for a short time retries by itself after a while (session/retries.ts).
// For a login or key that fails, it also tries once more first: switching lines or renewing a login
// can make a request or two fail to authenticate. Only if it fails again does it count as really invalid: the requester
// cannot fix that, so the admins get a private message, and another one when it works again.
import type { Executor, TurnEvent, TurnRequest } from '../contracts/index.ts';
import { outageOf } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import type { Outages } from '../session/index.ts';
import type { Alarm } from './line.ts';

const FIX = tr`Replace the API key or sign in again under "Overview" in the admin console, then click "Retry" on the failed tasks.`;

interface LoginWatch {
  tell: (a: Alarm) => void;
  /**
   * Bots other than the first (D-88) each have their own key, so it says which one; they may be renamed at any time, so
   * the name is asked for when needed.
   */
  whose: () => string;
  /** Whether its network line works now; one that does not use a line always works. */
  up: () => boolean;
}

/** Watches how every turn ends. */
export function watchLogin(inner: Executor, { tell, whose, up }: LoginWatch): { executor: Executor; outages: Outages } {
  let locked = false;
  async function* runTurn(req: TurnRequest): AsyncIterable<TurnEvent> {
    for await (const e of inner.runTurn(req)) {
      if (e.type === 'ended' && e.outcome === 'ok' && locked) {
        locked = false;
        tell({
          bad: false,
          title: tr`The model service works again${whose()}`,
          line: tr`New tasks can run.`,
          resumed: true,
        });
      }
      yield e;
    }
  }
  const kindOf: Outages['kindOf'] = (said, tries) => {
    const kind = outageOf(said);
    if (kind !== 'login') return kind;
    // While the line is down a failed authentication says nothing; it is judged once the line works.
    if (!locked && (!tries || !up())) return kind;
    if (!locked)
      tell({
        bad: true,
        title: tr`Authentication with the model service failed${whose()}; tasks cannot run`,
        line: FIX,
      });
    locked = true;
    return undefined;
  };
  return { executor: { ...inner, runTurn }, outages: { kindOf, up } };
}
