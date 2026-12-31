// Whether a Claude Code bot in direct mode gets the tools of its signed-in account (D-119): Notion, Figma and others
// connected in claude.ai. On by default, can be turned off.
import type { Bot } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { anyIn, runOf, setRun } from '../bot-edit.ts';
import { botTitle, GONE } from '../bots.ts';
import type { Act } from '../context.ts';
import type { Html } from '../html.ts';
import { press, row } from '../ui.ts';

/** Other agents and those in the sandbox have no such tools, so it returns empty. */
export function accountTools({ settings: { agent = 'claude-code', direct } }: Pick<Bot, 'settings'>) {
  if (!direct || agent !== 'claude-code') return undefined;
  return direct.accountTools === false ? tr`Off` : tr`On`;
}

export function accountToolsRow(b: Bot): Html {
  const on = accountTools(b) === tr`On`;
  const note = on
    ? tr`Members who can use this bot can read and write the account owner's content in Notion, Figma and other services through it, without approval.`
    : tr`Does not use Notion, Figma and others that the account's owner connected in claude.ai.`;
  const to = { bot: b.id ?? '', on: on ? '' : '1' };
  const action = press('bot-account-tools', on ? tr`Turn off` : tr`Turn on`, {
    kind: 'quiet mini',
    busy: tr`Saving`,
    with: to,
  });
  return row({
    lamp: on ? 'ok' : 'wait',
    title: tr`Tools of the Claude account: ${on ? tr`On` : tr`Off`}`,
    note,
    action,
  });
}

const flip: Act = (w, f) => {
  const b = anyIn(w, f);
  const run = b && runOf(w, b.id);
  if (!b || !run?.direct || !accountTools(b)) return GONE;
  const on = f.get('on') === '1';
  const { accountTools: _, ...own } = run.direct;
  setRun(w, b.id, { ...run, direct: { ...own, ...(on ? {} : { accountTools: false }) } });
  return {
    good: tr`The bot "${botTitle(w, b.id)}": the tools of the account are now ${on ? tr`on` : tr`off`}. Running tasks are not affected.`,
  };
};

export const accountToolsActs: Record<string, Act> = { 'bot-account-tools': flip };
