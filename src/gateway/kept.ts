// Keeps issued short-lived tokens in memory: reused until they expire, and shared by those asking at the same time.

/**
 * Remembers the result after the first use and starts over when it expired or failed; shared by those asking at the
 * same time.
 */
export class Kept<T> {
  readonly #kept = new Map<string, { value: Promise<T>; until: number }>();

  get(key: string, make: () => Promise<{ value: T; until: number }>): Promise<T> {
    const old = this.#kept.get(key);
    if (old && old.until > Date.now()) return old.value;
    const entry: { value: Promise<T>; until: number } = {
      value: make().then((m) => this.#done(entry, m)),
      until: Number.POSITIVE_INFINITY,
    };
    this.#kept.set(key, entry);
    entry.value.catch(() => this.#kept.get(key) === entry && this.#kept.delete(key));
    return entry.value;
  }

  #done(entry: { until: number }, m: { value: T; until: number }): T {
    entry.until = m.until;
    return m.value;
  }

  clear = () => this.#kept.clear();
}
