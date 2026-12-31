// Service status: how the service is doing, the configuration checks and the log.
import { LOG_COMMAND, readSettings, recentLog, serviceStatus, troublesIn } from '../../../config/index.ts';
import { retrySnapshot } from '../../../executor/index.ts';
import { plural, tr } from '../../../lang/index.ts';
import { clearBackground } from '../../background.ts';
import { checkSetup } from '../../doctor.ts';
import { checkMode } from '../../model-check.ts';
import { reasonOf, settled } from '../../repairs.ts';
import { botsOf, botTitle } from '../bots.ts';
import {
  type Act,
  change,
  hasSandboxed,
  type Part,
  type Reply,
  type Screen,
  settingsOf,
  type View,
  type Web,
} from '../context.ts';
import { buildingBox } from '../environment.ts';
import { type Html, html, trHtml, when } from '../html.ts';
import { computer, repairBox, repairRunning } from '../repair.ts';
import { inTerminal, outdated, serviceOf } from '../running.ts';
import { careful, checks, copy, later, more, press, row, rows } from '../ui.ts';
import { handle } from './fix.ts';
import { card, chip, empty, facts, pad } from './parts.ts';
import { uninstallActs, uninstallChoices } from './uninstall.ts';

function serviceCard(w: Web): Html {
  const now = serviceOf(w);
  const feishu = settingsOf(w)?.channel === 'feishu';
  const STATE = {
    on: chip('ok', tr`Running`),
    starting: chip('warn', tr`Starting`),
    off: chip('bad', tr`Not running`),
  };
  const LINK = {
    on: chip('warn', tr`Reconnecting`),
    starting: chip('off', tr`Not connected`),
    off: chip('off', tr`Not connected`),
  };
  const online = now.state === 'on' && now.pulse.online;
  const installed = serviceStatus() !== undefined;
  const lines: [string, Html | string][] = [
    [tr`Status`, STATE[now.state]],
    [tr`Feishu`, !feishu ? tr`not connected` : online ? chip('ok', tr`Connected`) : LINK[now.state]],
  ];
  if (inTerminal(w))
    lines.push([tr`Running in`, tr`a terminal. To stop or restart it, go back to that terminal and press Ctrl-C`]);
  if (now.state === 'on') lines.push([tr`Started`, when(now.pulse.startedAt)]);
  lines.push(
    [tr`Starts with the machine`, installed ? tr`yes` : tr`no`],
    [tr`Data directory`, html`<code>${w.state.dataDir}</code>`],
  );
  return card(
    tr`Service`,
    pad(facts(lines)),
    html`<div class="acts">${
      installed &&
      careful(
        tr`Stop the service`,
        tr`The bots no longer respond, and the service no longer starts with the machine. Data and configuration are kept.`,
        press('stop', tr`Stop the service`, { kind: 'no mini', busy: tr`Stopping` }),
      )
    }${uninstallChoices(w)}</div>`,
  );
}

const LOOKED = 1000;
const LISTED = 200;
const SHOWN = 20;

/** Lists errors first, with the same ones combined into one row; the whole log is folded. */
function logCard(): Html {
  const log = recentLog(LOOKED);
  if (!log.length)
    return card(tr`Log`, empty(tr`No log yet`, tr`The log is shown here when it runs as a system service.`));
  const troubles = troublesIn(log);
  const lines = troubles.slice(0, SHOWN).map(({ level, text, at, times }) => {
    const note = [at && when(at), times > 1 && tr`${times} times`].filter(Boolean).join(tr`; `);
    return row({ lamp: level === 'error' ? 'bad' : 'warn', title: text, note });
  });
  const all = log.slice(-LISTED).map(({ at, text }) => `${at ? `${when(at)}  ` : ''}${text}`);
  return card(
    tr`Log`,
    html`${lines.length ? rows(lines) : pad(html`<p class="soft">${tr`There are no errors in the recent log.`}</p>`)}${pad(
      troubles.length > SHOWN &&
        html`<p class="soft small">${trHtml`${troubles.length - SHOWN} earlier ${plural(troubles.length - SHOWN, 'kind of problem is', 'kinds of problems are')} not listed.`}</p>`,
      more(tr`The whole log (last ${all.length} lines)`, html`<pre tabindex="0">${all.join('\n')}</pre>`),
    )}`,
    tr`Problems in the last ${log.length} lines`,
  );
}

export const statusPage: View = (w): Screen => {
  const box = repairBox(w, [], 'status');
  const off = serviceOf(w).state === 'off';
  // One that runs in a terminal has to be restarted in that terminal.
  const acts =
    settingsOf(w)?.channel === 'feishu' &&
    !inTerminal(w) &&
    press('restart', off ? tr`Start the service` : tr`Restart the service`, {
      kind: off ? '' : 'quiet',
      busy: tr`Starting`,
    });
  return {
    title: tr`Service status`,
    lead: tr`How the service is running, the configuration checks and the log.`,
    at: 'status',
    ...(acts ? { actions: acts } : {}),
    body: html`${outdated(w)}${buildingBox(w, 'status')}${serviceCard(w)}
${card(tr`Configuration checks`, repairRunning(w) ? pad(box) : html`${box && pad(box)}${later('checks', tr`Checking the configuration and the connections to Feishu and the repositories`)}`)}
${logCard()}
${serviceStatus() !== undefined && html`<div class="foot">${tr`To follow it in a terminal:`}${copy(LOG_COMMAND)}</div>`}`,
  };
};

export const allChecks: Part = async (w: Web) => {
  const sandboxed = hasSandboxed(w);
  const setup = await checkSetup(w.state, false);
  // The items about the shared environment are also in setup; the same content is only shown once.
  const list = [...new Map([...computer(w, sandboxed), ...setup].map((c) => [c.text, c])).values()];
  const box = repairBox(w, list, 'status', sandboxed);
  const asking = press('models-ask', tr`Verify the models`, {
    kind: 'quiet mini',
    busy: tr`Verifying, which may take a few minutes`,
  });
  const note = html`<p class="soft small">${tr`The checks above do not ask the models. Verifying asks the model once with the settings of each bot, which uses a little quota.`}</p>`;
  return html`${box && pad(box)}${checks(list, handle(w))}${pad(html`${note}<div class="end">${asking}</div>`)}`;
};

/** Really asks the models once; bots with the same agent, account and model are only asked once. */
async function askModels(w: Web): Promise<Reply> {
  const asked = new Set<string>();
  const wrong: string[] = [];
  for (const b of botsOf(w)) {
    const { agent, direct, model, line } = b.settings;
    const same = JSON.stringify([agent, direct, model, !!line]);
    if (asked.has(same)) continue;
    asked.add(same);
    const bad = (await settled(() => checkMode(w.state, b))).find((c) => c.level === 'fail');
    if (bad) wrong.push(tr`The bot "${botTitle(w, b.id)}": ${reasonOf(bad)}. `);
  }
  return wrong.length ? { bad: wrong.join('') } : { good: tr`The models of all bots are verified.` };
}

export const systemActs: Record<string, Act> = {
  ...uninstallActs,
  'models-ask': askModels,
  'environment-retry': (w) => {
    retrySnapshot(w.state.dataDir);
    return serviceOf(w).state === 'on'
      ? { good: tr`The shared environment is being built again, which usually takes a few minutes.` }
      : { good: tr`The shared environment is built again once the service has started.` };
  },
  stream: (w, f) => {
    const feishu = readSettings(w.state.dataDir)?.feishu;
    if (!feishu) return { bad: tr`Feishu is not connected yet.` };
    const { stream: _, ...rest } = feishu;
    change(w, { feishu: f.get('on') ? rest : { ...rest, stream: false } });
    return { good: tr`Saved.` };
  },
  stop: async (w) =>
    w.runner.stop()
      ? {
          good: tr`The service was stopped and no longer starts with the machine. ${await clearBackground(w.state.dataDir)}`,
        }
      : { bad: tr`The service runs directly in a terminal. Press Ctrl-C there to stop it.` },
};
