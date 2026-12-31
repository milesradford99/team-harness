// The entry for members' computers (D-85), shared by bots in the sandbox and in direct mode (D-95).
import { type Computers, createComputers, entryProblem } from '../computers/index.ts';
import type { Bot } from '../config/index.ts';
import { tr } from '../lang/index.ts';
import { Grants } from '../policy/index.ts';
import { logTo } from './log.ts';
import type { Later } from './sandboxed.ts';
import { SetupError, type State } from './state.ts';

/**
 * Whether this bot's tasks can use members' computers. In direct mode always; in the sandbox the whole agent has to
 * move there, which only Claude Code can do.
 */
export const onComputers = ({ settings: s }: Bot) => !!s.direct || (s.agent ?? 'claude-code') === 'claude-code';

/**
 * If it is configured but cannot be used, says why; it does not start on an address outside the private network, so no
 * port is opened to the internet (INV-18).
 */
export function openComputers({ db, dataDir }: State, bots: Bot[], { tell, settle }: Later): Computers | undefined {
  const computers = bots[0]?.settings.computers;
  if (!computers) return undefined;
  const { listen: host, port } = computers;
  const log = logTo(tr`Computers`);
  if (!bots.some(onComputers)) {
    log(tr`"Computers" is not enabled: Pi is not supported in sandbox mode`, 'info');
    return undefined;
  }
  const problem = entryProblem(host);
  if (problem) throw new SetupError(problem);
  return createComputers({
    ...{ db, dataDir, host, port, tell, settle, log },
    admins: () => new Grants(db, 'brain').admins(),
    mayApprove: (who) => new Grants(db, 'brain').isAdmin(who),
    // For tests: no need to wait a minute before it counts as disconnected.
    ...(process.env.TH_GRACE_MS ? { graceMs: Number(process.env.TH_GRACE_MS) } : {}),
  });
}
