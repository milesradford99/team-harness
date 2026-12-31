// For a bot with backup accounts (D-105), brain decides whether the account a turn would use next is available; here
// are the questions it answers and what the card says. Queueing, release and time limits are shared with the other
// automatic retries, see retries.ts.

import { tr } from '../lang/index.ts';
import { shortClock } from './clock.ts';

export type AccountState =
  /** spare: not using the first choice. */
  | { ready: true; spare: boolean }
  /**
   * Used up. resetsAt: when it can go on without anyone doing anything; asking: a backup account is available and an
   * admin has to click.
   */
  | { ready: false; said: string; resetsAt: number; asking: boolean };

/** The accounts of one bot. */
export interface AccountDesk {
  /**
   * There are backup accounts: one that is used up is not asked again until it recovers, and new turns wait as well.
   * Without backups it is asked every time, as before.
   */
  readonly holds: boolean;
  /**
   * The state of the account for this session's next turn. model: when the turn names its own model (D-107), as some
   * quotas only cover certain models.
   */
  state(sessionKey: string, model?: string): AccountState;
}

type Waiting = Extract<AccountState, { ready: false }>;

/** The line on the card while waiting. */
export const waitLine = ({ said, resetsAt, asking }: Waiting): string =>
  tr`${said}. ${asking ? tr`Waiting for an admin to switch accounts. ` : ''}Continues automatically when it resets at ${shortClock(resetsAt)}`;

export const SWITCHED = tr`The account's quota is used up; switched to a backup account.`;
