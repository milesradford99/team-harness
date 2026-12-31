// Background tasks (D-102): what the agent may ask for when starting one, and how to put how it ended. All pure functions.
import type { BackgroundState } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { MAX_HOURS, USUAL_HOURS } from './background-guide.ts';
import type { Job, PendingWait } from './wait-store.ts';

const MAX_NAME = 60;

export type Input = Record<string, string | number | undefined>;
export type Ended = Exclude<BackgroundState, { state: 'running' }>;

/** How it ended, written on the card and told to the agent. */
export function endText({ kind, job, until }: Pick<PendingWait, 'kind' | 'until'> & { job: Job }, s: Ended): string {
  const what = tr`The background ${kind === 'run' ? tr`command` : tr`service`} "${job.name}"`;
  const late = Date.now() >= until && (kind === 'serve' || s.state === 'gone');
  if (late || (s.state === 'ended' && s.how === 'timeout'))
    return tr`${what} reached its maximum running time and was stopped`;
  if (s.state === 'gone')
    return tr`${what} was interrupted by a restart of the machine or a crash and was not run again`;
  const code = `${s.how === 'exit' ? tr`exit code` : tr`signal`} ${s.code ?? tr`unknown`}`;
  if (kind === 'serve') return tr`${what} is no longer running (${code})`;
  return s.how === 'exit' && s.code === '0' ? tr`${what} finished` : tr`${what} ended abnormally (${code})`;
}

const FIX =
  'Read the log and explain the cause. If the service is still needed, fix it and start it again under the same name. If it stopped because its time was up, tell the requester that it can be extended or run indefinitely, and leave that to them.';

/** Checks what was given when starting it. */
export function asked(input: Input) {
  const kind = input.what === 'service' ? ('serve' as const) : ('run' as const);
  const name = String(input.name ?? '').trim();
  const command = String(input.command ?? '').trim();
  const port = kind === 'serve' ? Number(input.port) : undefined;
  if (!name || [...name].length > MAX_NAME || name.includes('\n'))
    throw new Error(`name must be a single line of at most ${MAX_NAME} characters.`);
  if (!command) throw new Error('command is missing.');
  if (kind === 'run' && !input.next) throw new Error('next is missing: what to do once the command ends.');
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536))
    throw new Error('port is missing: the port the service listens on, from 1 to 65535.');
  const hours = Math.min(Number(input.hours) > 0 ? Number(input.hours) : USUAL_HOURS[kind], MAX_HOURS);
  const always = kind === 'serve' && input.hours === 0;
  return { kind, name, command, port, hours, always, next: String(input.next ?? FIX) };
}
