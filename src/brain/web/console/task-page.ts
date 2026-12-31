// The task page (D-96): which internal address to open it on and turning it off; who is signed in on which devices, and
// signing one of them out.
import { insideAddresses } from '../../../computers/index.ts';
import { TASK_PAGE_PORT } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { TaskPageStore } from '../../../task-page/index.ts';
import { taskPageProblem } from '../../task-page.ts';
import { type Act, change, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { type Html, html, stamp, table } from '../html.ts';
import { button, careful, field, form, press, select } from '../ui.ts';
import { block, card, empty, facts, Names, pad } from './parts.ts';
import { portProblem } from './ports.ts';

function entryCard(w: Web): Html {
  const now = settingsOf(w)?.taskPage;
  if (now) {
    return card(
      tr`Where to open it`,
      pad(
        facts([
          [tr`Internal address`, html`<code>${now.listen}</code>`],
          [tr`Port`, html`<code>${now.port}</code>`],
        ]),
        html`<p class="soft small">${tr`If the server has a firewall, open this port to the internal network and not to the internet.`}</p>`,
      ),
      careful(
        tr`Disable`,
        tr`The port closes at once and result cards no longer show "Got it". Devices stay signed in.`,
        press('task-page-off', tr`Disable`, { kind: 'no mini' }),
      ),
    );
  }
  const here = insideAddresses();
  if (!here.length)
    return block(
      empty(
        tr`There is no internal address to use`,
        tr`This server has no internal IP address. To avoid exposing it to the internet, this cannot be enabled.`,
      ),
    );
  return card(
    tr`Where to open it`,
    pad(
      html`<p class="soft">${tr`Once enabled, members can open it on a computer or phone connected to the company network. The content is encrypted in transit. Someone able to tamper with traffic on the internal network could still impersonate members, so do not enable it if there are people on the company network you do not trust.`}</p>`,
      form(
        'task-page-on',
        tr`Enabling`,
        html`<div class="line">${select(
          'listen',
          tr`Internal address`,
          here.map((a) => [a, a]),
        )}${field('port', tr`Port`, { type: 'number', value: String(TASK_PAGE_PORT), required: true })}${button(tr`Enable`)}</div>`,
      ),
    ),
  );
}

export const taskPageView: View = (w): Screen => {
  const why = taskPageProblem();
  const base = {
    title: tr`Member task page`,
    at: 'task-page',
    lead: tr`Members see in one place, on a computer or phone, the tasks that need them: approving, answering and confirming results. Everyone only sees their own tasks.`,
  };
  if (why) return { ...base, body: block(empty(tr`This environment does not support it`, why)) };
  const names = new Names(w);
  const signedIn = new TaskPageStore(w.state.db)
    .all()
    .map((d) => [
      names.person(`${d.who.channel}:${d.who.id}`),
      d.name,
      stamp(d.signedInAt),
      stamp(d.seenAt),
      careful(
        tr`Sign it out`,
        tr`This device loses access at once and has to sign in again before the next use.`,
        press('task-page-drop', tr`Sign it out`, { kind: 'no mini', with: { id: d.id } }),
      ),
    ]);
  const how = settingsOf(w)?.taskPage
    ? tr`Members send /tasks to the bot in a private chat and click "Open the task page" to sign in.`
    : tr`Once enabled, members sign in by sending /tasks to the bot in a private chat.`;
  return {
    ...base,
    body: html`${entryCard(w)}
${card(tr`Signed-in devices`, table([tr`Member`, tr`Device`, tr`Signed in at`, tr`Last used`, ''], signedIn, empty(tr`No devices yet`, how)))}`,
  };
};

export const taskPageActs: Record<string, Act> = {
  'task-page-on': (w, f) => {
    const [listen, port] = [f.get('listen'), Number(f.get('port'))];
    const why = taskPageProblem();
    if (why) return { bad: why };
    // Only what is listed on the page, so an address on the internet cannot be entered (INV-20).
    if (!insideAddresses().includes(listen)) return { bad: tr`Choose an internal address of this server.` };
    const clash = portProblem(w, 'taskPage', { listen, port });
    if (clash) return { bad: clash };
    change(w, { taskPage: { listen, port } });
    return { good: tr`Enabled.` };
  },
  'task-page-off': (w) => {
    change(w, { taskPage: undefined });
    return { good: tr`Disabled.` };
  },
  'task-page-drop': (w, f) => {
    new TaskPageStore(w.state.db).remove(f.get('id'));
    return { good: tr`The device was signed out.` };
  },
};
