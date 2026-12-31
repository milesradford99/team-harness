// Descriptions and parameters of the agent's three tools for background tasks (D-102). Only for bots in direct mode,
// and not in automatic runs of scheduled tasks.
import type { TurnTool } from '../contracts/index.ts';

/** Forgotten ones pile up; the same as how many things can be waited for at once. */
export const MAX_JOBS = 3;
/** When no duration is given: commands that take hours, pages looked at the same day. An estimate, not measured. */
export const USUAL_HOURS = { run: 12, serve: 24 } as const;
/** A process nobody remembers must not occupy the machine forever; the same as the longest single wait. */
export const MAX_HOURS = 7 * 24;
/**
 * The end time recorded for a web service that runs indefinitely: too far away to be reached, so time limits are stored
 * and compared as usual without special handling.
 */
export const FOREVER = Date.UTC(9999, 0, 1);

type Told = Omit<TurnTool, 'call'>;
const NAME = 'A name of at most 60 characters, such as "Order preview page"';

export const BACKGROUND_TOOLS: Record<'run' | 'check' | 'stop', Told> = {
  run: {
    name: 'run_background',
    description: `Runs a long command or a web service in the background, where it survives the end of this round and a restart of Team Harness. Run what finishes within a few minutes directly. Use this instead of nohup or &, which are cleaned up with the round.
command: when it ends, a new round starts with the exit code and the end of the log. After starting it, report where things stand and end the round instead of waiting. A reboot of the machine interrupts it, and it is not run again.
service: returns the URL once the port responds; include it in your answer. If it exits unexpectedly it is restarted, and a new round starts only if that fails. The platform adds no login, so anyone who can reach the port can open it. If it needs protection, the service has to provide it.
It runs in the working directory with this machine's own environment, without the team's shared commands, th or the team's credentials, and does not go through the network line. So do not run agents or call model services in it. Starting one with an existing name stops the old one first, which is how you update or extend it. At most ${MAX_JOBS} per thread.`,
    input: {
      what: {
        type: 'string',
        description: 'command for something that ends, service for a web service that stays up',
        options: ['command', 'service'],
      },
      name: { type: 'string', description: NAME },
      command: {
        type: 'string',
        description:
          'Passed to bash; it can have several lines and needs no & at the end. A service listens on 0.0.0.0 if colleagues should open it, or on 127.0.0.1 if only you check it',
      },
      port: { type: 'number', description: 'The port the service listens on, required for service', optional: true },
      hours: {
        type: 'number',
        description: `How many hours it may run, after which it is stopped and you are notified, at most ${MAX_HOURS}. The default is ${USUAL_HOURS.run} for a command and ${USUAL_HOURS.serve} for a service. 0 for a service means it runs indefinitely; use that only when the requester clearly asks for it. If you later restart it under the same name and omit this, it stays indefinite`,
        optional: true,
      },
      next: {
        type: 'string',
        description: 'What to do once the command ends, written to your future self, required for command',
        optional: true,
      },
    },
  },
  check: {
    name: 'check_background',
    description: 'Lists the background jobs of this thread. With name, returns the latest log of that one.',
    input: { name: { type: 'string', description: 'Omit it to list all', optional: true } },
    readOnly: true,
  },
  stop: {
    name: 'stop_background',
    description: 'Stops a background job of this thread. Stop those that are no longer needed.',
    input: { name: { type: 'string', description: 'The name it was started with' } },
  },
};
