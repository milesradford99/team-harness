// Reads the service's log: when each entry was written and its level. The service adds the level when writing
// (src/brain/log.ts).

export interface LogLine {
  /** When it was written (ms). */
  at: number;
  level: 'error' | 'warn' | 'info';
  text: string;
}

const levelOf = (mark: number): LogLine['level'] => (mark <= 3 ? 'error' : mark === 4 ? 'warn' : 'info');

/**
 * The output of journalctl -o json, one entry per line. Content with control characters is written as a list of bytes.
 */
export const fromJournal = (out: string): LogLine[] =>
  out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const { MESSAGE: said, PRIORITY, __REALTIME_TIMESTAMP: at } = JSON.parse(l);
      const text = Array.isArray(said) ? Buffer.from(said).toString('utf8') : String(said ?? '');
      return { at: Number(at) / 1000, level: levelOf(Number(PRIORITY ?? 6)), text };
    });
