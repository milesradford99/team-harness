// A fake code platform (D-70, D-110): tests change now directly, and the next look sees it. The real lookups are in
// src/gateway/watch.test.ts.
import assert from 'node:assert/strict';
import type {
  ChangeRef,
  ChangeState,
  ChangeWatcher,
  Feedback,
  TurnRequest,
  TurnTool,
} from '../../src/contracts/index.ts';
import { OPEN } from './channel-drivers.ts';

export const prOf = (repo: string, n = 12) => `https://forge.test/${repo}/pull/${n}`;
export const PR = prOf('acme/order-service');

/** Cannot be looked up while broken; IDs listed in each use their own. */
export class FakeWatcher implements ChangeWatcher {
  now: ChangeState = OPEN;
  readonly each: Record<number, ChangeState> = {};
  broken = '';
  /** The time of every look. */
  readonly at: number[] = [];
  get looks() {
    return this.at.length;
  }
  find(url: string) {
    const [, name, n] = /^https:\/\/forge\.test\/(.+)\/pull\/(\d+)$/.exec(url) ?? [];
    return name ? { ref: { system: 'forge', name }, number: Number(n), url } : undefined;
  }
  async look({ number }: ChangeRef) {
    this.at.push(Date.now());
    if (this.broken) throw new Error(this.broken);
    return { ...(this.each[number] ?? this.now) };
  }
}

/** A review just submitted by another member. */
export const review = (id: string, more: Partial<Feedback> = {}): Feedback => ({
  ...{ id, kind: 'review', at: Date.now(), empty: false, trusted: true, byAuthor: false },
  ...more,
});

export type Call = Record<string, string | number>;
/** Calls the wait tool for the agent and returns what it was told. */
export const wait = async (req: TurnRequest | undefined, c: Call): Promise<string> => {
  const tool = req?.tools?.find((t) => t.name === 'wait');
  assert.ok(tool, 'was given wait');
  return (tool as TurnTool).call(c).catch((e: Error) => `错误：${e.message}`);
};
