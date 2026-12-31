// team-harness takeover: someone on this machine takes over a thread and hands it back to the brain when done.
// Meanwhile the thread is locked, so the brain does not write to it at the same time (INV-09).
import { everyBot, readSettings } from '../config/index.ts';
import { type AgentName, takeover } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory } from '../policy/index.ts';
import { type PastTurn, pastTurns, TopicLocks } from '../session/index.ts';
import { accountAt, sessionRunOf } from './direct.ts';
import { ownClaudeCommand } from './own-login.ts';
import { Prompt } from './prompt.ts';
import type { State } from './state.ts';

const LIST = 20;

/** Recent threads, each with its last question only. */
function recent({ db }: State): string {
  const names = new AccessHistory(db);
  const last = new Map<string, PastTurn>();
  for (const t of pastTurns(db, { limit: 500 })) if (!last.has(t.sessionKey)) last.set(t.sessionKey, t);
  if (!last.size) return tr`There are no sessions to take over yet.`;
  const rows = [...last.values()].slice(0, LIST).map((t) => {
    const question = t.prompt.trim().split('\n')[0]?.slice(0, 40) ?? '';
    return tr`  ${t.sessionKey}  ${names.nameOf(t.group)}  ${t.commander.name}: ${question}`;
  });
  return [tr`Recent threads (to take one over: team-harness takeover <session>)`, ...rows].join('\n');
}

export async function takeOver(state: State, sessionKey: string | undefined): Promise<string> {
  if (!sessionKey) return recent(state);
  const last = pastTurns(state.db, { sessionKey, limit: 1 })[0];
  const id = last?.agentSessionId;
  if (!id)
    throw new Error(
      tr`The session ${sessionKey} does not exist or has not started. Run team-harness takeover to see the sessions you can take over.`,
    );
  const settings = readSettings(state.dataDir);
  const direct = sessionRunOf(state, settings, last.bot, sessionKey);
  const bot = settings && everyBot(settings).find((b) => b.id === last.bot);
  const own = bot?.settings;
  const lined = own?.line;
  const locks = new TopicLocks(`${state.dataDir}/locks`);
  const lock = locks.acquire(sessionKey);
  if (!lock.ok) throw new Error(tr`A task is running in this thread. Try again when it has finished.`);
  const prompt = new Prompt();
  try {
    const t = takeover(
      {
        dataDir: state.dataDir,
        agent: last.agent as AgentName,
        direct,
        ownClaude: ownClaudeCommand(state.dataDir, accountAt(state.db, bot, sessionKey) ?? ''),
      },
      sessionKey,
      id,
    );
    console.log(
      [
        tr`You have taken over the session and the bot has paused in this thread. Run this in another terminal:`,
        `\n  ${t.command}\n`,
        tr`Note: from now on it uses ${direct?.home ? tr`the separate Claude login` : tr`your own login`}, without the sandbox and access checks, and the files in the directory were written by the agent. Check each action before you approve it.`,
        // The separately signed-in one is run by team-harness claude and still goes through the line.
        ...(lined && !direct?.home
          ? [
              tr`Requests made during the takeover do not go through the network line; they use this machine's own network.`,
            ]
          : []),
      ].join('\n'),
    );
    await prompt
      .ask(tr`When you are done and have exited the agent, press Enter to hand the session back`)
      .catch(() => '');
    t.finish();
  } finally {
    prompt.close();
    locks.release(sessionKey);
  }
  return tr`The session was handed back. The next time you mention the bot, it continues from the current progress.`;
}
