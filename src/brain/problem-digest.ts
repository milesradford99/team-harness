// Which problems are worth handing to an agent, and how they are written for it (D-136).
import { Versions } from '../config/index.ts';
import { language } from '../lang/index.ts';
import { ISSUES } from './problem-reports.ts';
import type { Problem, Source } from './problems.ts';

/** How many go into one analysis: more would be looked at superficially. The rest stays for the next one. */
export const MAX_LISTED = 20;
/** Analyzed before, but so much more frequent since that the earlier conclusion may no longer hold. */
const WORSE = { factor: 3, atLeast: 10 };

/** How often each problem had occurred when it was last handed to an agent, by Problem.id. */
export type Handed = Record<string, number>;

/** Not handed over yet, or clearly worse since. What did not occur for a week is forgotten, and new if it returns. */
export const unhandled = (all: Problem[], handed: Handed): Problem[] =>
  all.filter(({ id, times, minor }) => {
    const before = handed[id];
    return !minor && (before === undefined || (times >= WORSE.atLeast && times >= before * WORSE.factor));
  });

/** What was handed over before and still occurs, and what is handed over now. */
export const handedNow = (all: Problem[], handed: Handed, given: Problem[]): Handed => ({
  ...Object.fromEntries(all.flatMap(({ id }) => (handed[id] === undefined ? [] : [[id, handed[id]]]))),
  ...Object.fromEntries(given.map(({ id, times }) => [id, times])),
});

const SOURCES: Record<Source, string> = {
  log: 'service log',
  task: 'failed task',
  tool: 'server-side tool',
  call: 'tool call inside a task',
};
const stamp = (at: number) => new Date(at).toLocaleString('sv-SE').slice(0, 16);

const entry = (p: Problem, i: number) => {
  const when = p.times > 1 ? `${p.times} times from ${stamp(p.first)} to ${stamp(p.last)}` : `once at ${stamp(p.last)}`;
  return `${i + 1}. [${SOURCES[p.source]}, ${p.level === 'bad' ? 'error' : 'warning'}] ${when}\n   ${p.safe}`;
};

export function digest(given: Problem[], all: Problem[]): string {
  const minor = all.filter((p) => p.minor);
  const left = all.length - minor.length - given.length;
  return [
    `Team Harness ${Versions.running ?? 'running from source'}, interface language ${language}. The last 7 days, up to ${stamp(Date.now())}. Issues of Team Harness: ${ISSUES}`,
    given.map(entry).join('\n'),
    ...(left > 0 ? [`${left} more were analyzed before or are left for the next analysis.`] : []),
    ...(minor.length
      ? [
          `For information only, as they recover by themselves or are part of normal work:\n${minor
            .slice(0, MAX_LISTED)
            .map((p) => `- ${p.times} times: ${p.safe}`)
            .join('\n')}`,
        ]
      : []),
  ].join('\n\n');
}
