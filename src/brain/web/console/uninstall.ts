// Uninstalling on the "Service status" page (D-125): keep or delete the data, and the last page afterwards.
import { fileURLToPath } from 'node:url';
import { outside } from '../../../computers/index.ts';
import { tr } from '../../../lang/index.ts';
import { type Uninstalled, uninstall } from '../../uninstall.ts';
import type { Act, Screen, Web } from '../context.ts';
import { type Html, html } from '../html.ts';
import { inTerminal } from '../running.ts';
import { alert, button, careful, copy, field, form, head, press, sheet } from '../ui.ts';

/** What has to be typed before the data is deleted, the same as for `team-harness vm uninstall`. */
const NAME = 'team-harness';
/** By then the browser has long received the last page. */
const LEAVE_MS = 10_000;

/** The two kinds are separate, so that nobody deletes the data by overlooking a choice. */
export function uninstallChoices(w: Web): Html {
  if (outside())
    return careful(
      tr`Uninstall`,
      tr`The service runs in a virtual machine. Run this command on the computer itself; it makes a backup and then deletes the virtual machine with all its data.`,
      copy('team-harness vm uninstall'),
    );
  const dir = w.state.dataDir;
  const both = tr`Running tasks are interrupted. `;
  return html`${careful(
    tr`Uninstall`,
    tr`${both}The service and the program are deleted. The data in ${dir} is kept, and a new installation continues with it.`,
    press('uninstall', tr`Uninstall`, { kind: 'no mini', busy: tr`Uninstalling` }),
  )}${careful(
    tr`Uninstall and delete data`,
    tr`${both}The service, the program and everything in ${dir} are deleted. This cannot be undone. Before that, a backup is saved to your home directory. It does not include credentials and logins, the agents' conversations, or code in threads that was not pushed.`,
    form(
      'uninstall',
      tr`Uninstalling`,
      html`<input type="hidden" name="data" value="delete">`,
      field('name', tr`Type ${NAME} to confirm`, { required: true }),
      html`<div class="end">${button(tr`Delete all`, 'no mini')}</div>`,
    ),
  )}`;
}

function last(w: Web, data: boolean, { backup, left }: Uninstalled): Screen {
  const title = tr`Team Harness was uninstalled`;
  const more = [
    tr`The apps created in Feishu and on the code platforms still exist, and so do the access tokens. Delete them there if you no longer need them.`,
    tr`System packages, system settings and agent programs that were installed for it were kept, as other programs may use them.`,
    !w.versions &&
      tr`It ran from source. Delete the source directory yourself: ${fileURLToPath(new URL('../../../../', import.meta.url))}`,
  ].filter((s) => s !== false);
  return {
    title,
    at: 'none',
    body: html`${head(title, tr`You can close this page.`)}${left.length > 0 && alert('warn', tr`These could not be deleted completely. Delete them yourself: ${left.join(tr`; `)}`)}${sheet(
      html`<h2>${data ? tr`The backup` : tr`The data was kept`}</h2><p class="soft">${
        data
          ? tr`It is not encrypted and contains the text of tasks and answers, so keep it safe. To use it, install Team Harness again and run team-harness restore.`
          : tr`Install Team Harness again to continue with it, or delete this directory if you no longer need it.`
      }</p>`,
      copy(backup ?? w.state.dataDir),
    )}${sheet(html`<h2>${tr`What is still there`}</h2>${more.map((s) => html`<p class="soft">${s}</p>`)}`)}`,
  };
}

export const uninstallActs: Record<string, Act> = {
  uninstall: async (w, f) => {
    const data = f.get('data') === 'delete';
    if (outside()) return { bad: tr`Run team-harness vm uninstall on the computer itself.` };
    if (inTerminal(w))
      return { bad: tr`The service runs directly in a terminal. Press Ctrl-C there to stop it, then uninstall.` };
    if (data && f.get('name') !== NAME) return { bad: tr`Nothing was deleted. Type ${NAME} to confirm.` };
    const done = await uninstall(w.state, { runner: w.runner, versions: w.versions, data });
    w.gone = last(w, data, done);
    console.log(tr`Team Harness was uninstalled`);
    setTimeout(() => w.leave?.(), LEAVE_MS).unref();
    return {};
  },
};
