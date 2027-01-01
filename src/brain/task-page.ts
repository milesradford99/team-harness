// How the task page (D-96) is wired up: channels, session layer and entry. How the entry is isolated and which
// addresses count as private are the same as for the computers' entry (computers).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { boxed, isInside, listenAt } from '../computers/index.ts';
import type { Settings } from '../config/index.ts';
import type { ChannelAdapter, Inbox } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { createTaskPage, type TaskPage } from '../task-page/index.ts';
import { logTo } from './log.ts';
import { SetupError, type State } from './state.ts';
import { markdown } from './web/markdown.ts';
import { chosenZone } from './zone.ts';

/** Whether this machine can use it; if not, says why. */
export function taskPageProblem(): string | undefined {
  const found = (process.env.PATH ?? '').split(':').some((dir) => dir && existsSync(join(dir, 'bwrap')));
  return found
    ? undefined
    : tr`bubblewrap is not installed on the server. The port of the task page has to run in an isolated environment, so install it first.`;
}

/**
 * Nothing without a configuration. Does not start on an address outside the private network, so no port is opened to
 * the internet (INV-20).
 */
export function taskPageFor(
  { db, dataDir }: State,
  s: Settings,
  channel: ChannelAdapter,
  inbox: () => Inbox,
): TaskPage | undefined {
  if (!s.taskPage) return undefined;
  const { listen: host, port } = s.taskPage;
  const log = logTo(tr`Task page`);
  const problem = taskPageProblem();
  if (problem) return void log(tr`Not enabled: ${problem}`, 'warn');
  if (!isInside(host))
    throw new SetupError(tr`${host} is not a private address; the task page can only listen on private addresses`);
  return createTaskPage({
    ...{ db, host, listen: listenAt(host), port, channel, inbox, log, inside: isInside },
    zone: chosenZone,
    render: (text) => markdown(text).text,
    box: (child) => boxed(child, dataDir),
  });
}
