// A direct-mode bot working with registered accounts (D-105): one executor per account, chosen for every turn by
// account-pick.ts; when the account changes, the conversation is moved there first,
// and the session id, model and thinking effort stay the same. Bots without backup accounts go through here too: when
// the account is changed in the admin console, existing threads still continue.
// The quota mentioned during a turn is recorded here as well: used up, or available again.
import type { DatabaseSync } from 'node:sqlite';
import type { Executor, TurnEvent, TurnRequest } from '../contracts/index.ts';
import { type AgentName, accountHome, hasRecord, moveRecord } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import type { AccountPick } from './account-pick.ts';
import { clearSpent, noteSpent, sessionAccount, setSessionAccount } from './account-state.ts';

interface Switching {
  dataDir: string;
  db: DatabaseSync;
  agent: AgentName;
  pick: AccountPick;
  model: string | undefined;
  /**
   * Registered accounts of the same kind, including ones the bot does not use now: a conversation may still be there.
   */
  known: () => string[];
  /** The executor using this account. */
  open: (account: string) => Executor;
}

export function switching({ dataDir, db, agent, pick, model = '', known, open }: Switching): Executor {
  const each = new Map(pick.all.map((id) => [id, open(id)]));
  const first = each.get(pick.first) as Executor;
  const home = (account: string) => accountHome(dataDir, account);
  const targetOf = (sessionKey: string, own?: string) => pick.target(sessionKey, own) ?? pick.first;

  /**
   * In which account the conversation is now. Sessions from before the update have no record, so each account is
   * searched.
   */
  const placeOf = (sessionKey: string, sessionId: string) =>
    sessionAccount(db, sessionKey) ?? known().find((id) => hasRecord(agent, home(id), sessionId));

  /** Makes this session resumable in the account to be used; returns whether it can continue. */
  function settle(sessionKey: string, sessionId: string, own?: string): ReturnType<Executor['transcript']> {
    const to = targetOf(sessionKey, own);
    const from = placeOf(sessionKey, sessionId);
    if (from === undefined || from === to) return each.get(to)?.transcript(sessionKey, sessionId) ?? 'missing';
    try {
      const state = moveRecord({ dataDir, agent, from: home(from), to: home(to) }, sessionKey, sessionId);
      if (state === 'ok') setSessionAccount(db, sessionKey, to);
      return state;
    } catch (e) {
      console.error(
        tr`[Accounts] Cannot move the conversation of session ${sessionKey} to ${to}: ${(e as Error).message}`,
      );
      return 'missing';
    }
  }

  /** Listens for the quota mentioned in this turn and records it for the model really used. */
  function heard(account: string, used: string, e: TurnEvent) {
    if (e.type === 'plan' && e.windows.every((w) => w.used < 1)) clearSpent(db, account, used);
    if (e.type === 'ended' && e.spent)
      noteSpent(db, account, used, e.said ?? tr`The account's quota is used up`, e.spent);
  }

  async function* runTurn(req: TurnRequest): AsyncIterable<TurnEvent> {
    const { sessionKey, resume } = req;
    const own = req.model?.name;
    const now = pick.state(sessionKey, own);
    // Another task used it up while this one was preparing: no request is made and it goes back to wait
    // (session/retries.ts).
    if (pick.holds && !now.ready) {
      const { said, resetsAt } = now;
      return yield { type: 'ended', sessionId: resume, outcome: 'error', error: said, said, spent: { resetsAt } };
    }
    // If the account was switched after the check and the conversation cannot be moved, this turn still runs in the
    // account that has it.
    const moved = !resume || settle(sessionKey, resume, own) === 'ok';
    const at = sessionAccount(db, sessionKey);
    const account = !moved && at !== undefined && each.has(at) ? at : targetOf(sessionKey, own);
    setSessionAccount(db, sessionKey, account);
    for await (const e of (each.get(account) ?? first).runTurn(req)) {
      heard(account, own ?? model, e);
      yield e;
    }
  }

  return {
    ...first,
    runTurn,
    transcript: (sessionKey, sessionId) => settle(sessionKey, sessionId),
    // Only the current conversation moves along, so an earlier one can be in any account; a copy left by a move is
    // shorter.
    past: (sessionKey, sessionId) =>
      [...each.values()].map((x) => x.past(sessionKey, sessionId)).reduce((a, b) => (b.length > a.length ? b : a)),
    interject: (sessionKey, a) => [...each.values()].some((x) => x.interject(sessionKey, a)),
    async discard(sessionKey) {
      await first.discard(sessionKey);
      setSessionAccount(db, sessionKey, undefined);
    },
  };
}
