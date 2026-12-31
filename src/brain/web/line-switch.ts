// The switch of each bot: whether its model requests go through the network line (D-89). There is only one line, set up
// in line-step.ts; this only decides who uses it.

import { type Bot, firstBot, otherBots, type Settings } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { tryModel } from '../models.ts';
import { reasonOf } from '../repairs.ts';
import { botsOf, botTitle, GONE, lineSwitched, switchLine } from './bots.ts';
import { type Act, settingsOf, type Web } from './context.ts';
import type { Html } from './html.ts';
import { html } from './html.ts';
import { press, row } from './ui.ts';

const NAME = tr`Reach the model through the network line`;

/**
 * Whether it is on or off now, why, and how to change it. many: several bots are listed in one place, so says which
 * one.
 */
export function lineRow(w: Web, id: string | undefined, many = false): Html {
  const line = settingsOf(w)?.line;
  const b = botsOf(w).find((x) => x.id === id);
  const who = many ? botTitle(w, id) : NAME;
  if (!line) {
    const action = html`<a class="btn quiet mini" href="guide/line">${tr`Set up the network line`}</a>`;
    return row({
      lamp: 'wait',
      title: tr`${who}: off`,
      note: tr`No network line is set up yet; model requests leave directly from this machine.`,
      action,
    });
  }
  const flip = (label: string, on: string, kind: string) =>
    press('bot-line', label, {
      kind,
      busy: on ? tr`Verifying, up to 3 minutes` : tr`Saving`,
      with: { bot: id ?? '', on },
    });
  if (b?.settings.line) {
    const note = tr`Exit ${line.exit.ip} (${line.exit.region}). If the line is down, tasks fail instead of using the network of this machine.`;
    return row({ lamp: 'ok', title: tr`${who}: on`, note, action: flip(tr`Turn off`, '', 'quiet mini') });
  }
  const note = tr`Model requests leave directly from this machine, and the model provider sees its address.`;
  return row({ lamp: 'wait', title: tr`${who}: off`, note, action: flip(tr`Turn on`, '1', 'mini') });
}

/** Really asks once through the line before turning it on; if that fails, changes nothing and returns why. */
export async function tryLine(w: Web, b: Bot, on: boolean): Promise<string | undefined> {
  const s = settingsOf(w);
  if (on && s) {
    const next: Settings = lineSwitched(s, b.id, true);
    const r = await tryModel(w.state, b.id ? (otherBots(next).find((x) => x.id === b.id) ?? b) : firstBot(next));
    if ('bad' in r) return reasonOf(r.bad);
  }
  switchLine(w, b.id, on);
  return undefined;
}

const switchAct: Act = async (w, f) => {
  const s = settingsOf(w);
  const id = f.get('bot') || undefined;
  const on = f.get('on') === '1';
  const b = botsOf(w).find((x) => x.id === id);
  if (!s || !b) return GONE;
  if (on && !s.line) return { go: 'guide/line', bad: tr`Set up the network line first.` };
  const bad = await tryLine(w, b, on);
  if (bad !== undefined) return { bad: tr`It was not turned on. ${bad}` };
  const how = on
    ? tr`now goes through the network line, which was verified`
    : tr`no longer goes through the network line; its model requests leave directly from this machine`;
  return { good: tr`The bot "${botTitle(w, id)}" ${how}.` };
};

export const lineSwitchActs: Record<string, Act> = { 'bot-line': switchAct };
