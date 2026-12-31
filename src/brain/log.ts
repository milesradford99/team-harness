// Levels of the service log: error, warning, information. Without a level it counts as an error.
import { format } from 'node:util';

export type Level = 'error' | 'warn' | 'info';

/** The log of one part, with the name of the part in front of each entry. */
export const logTo =
  (part: string) =>
  (text: string, level: Level = 'error') =>
    console[level](`[${part}] ${text}`);

/**
 * If it is not for a terminal, each entry starts with its level in the form `<3>` that systemd understands (sd-daemon):
 * journalctl colors and filters by it and does not show it.
 * Only the first line counts as an error; the stack trace below is explanation. Everything goes to stderr so it does
 * not mix with the terminal channel's answers.
 */
export function markLevels() {
  if (process.stderr.isTTY) {
    console.info = console.warn;
    return;
  }
  for (const [level, mark] of [
    ['error', 3],
    ['warn', 4],
    ['info', 6],
    ['log', 6],
  ] as const) {
    console[level] = (...args: unknown[]) => {
      const [first, ...more] = format(...args).split('\n');
      process.stderr.write(`${[`<${mark}>${first}`, ...more.map((l) => `<6>${l}`)].join('\n')}\n`);
    };
  }
  // What Node itself writes on a crash has no level, so an entry of its own is added.
  process.on('uncaughtExceptionMonitor', (e) => console.error(e));
}
