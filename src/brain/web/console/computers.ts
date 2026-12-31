// Computers (D-85): which internal address to listen on and turning it off; who paired which computers, unpairing them,
// and withdrawing a person's right to connect computers.
import { ComputerStore, insideAddresses, type Paired, SEEN_MS } from '../../../computers/index.ts';
import { boxCheck, COMPUTER_PORT, everyBot } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { onComputers } from '../../computers.ts';
import { cliUser } from '../../state.ts';
import { type Act, change, type Screen, settingsOf, type View, type Web } from '../context.ts';
import type { Member } from '../data.ts';
import { type Html, html, stamp, table, trHtml } from '../html.ts';
import { button, careful, field, form, press, select } from '../ui.ts';
import { block, card, chip, empty, facts, Names, pad } from './parts.ts';
import { portProblem } from './ports.ts';

/** Why the present configuration cannot use this. */
function unsupported(w: Web): string | undefined {
  const s = settingsOf(w);
  if (!s) return undefined;
  if (!everyBot(s).some(onComputers))
    return tr`Pi in sandbox mode does not support members' computers. Change the agent of a bot to Claude Code, or switch it to direct mode.`;
  // Direct mode does not require it to be installed, but the process that looks after the port does (INV-18).
  const box = boxCheck();
  return box.level === 'fail'
    ? tr`The process that looks after the port needs the sandbox. ${box.text}. ${box.fix ?? ''}`
    : undefined;
}

const PORTS = tr`The first port is for connections, the second is only open while someone is pairing. If the server has a firewall, open both ports to the internal network and not to the internet.`;

function entryCard(w: Web): Html {
  const now = settingsOf(w)?.computers;
  if (now) {
    return card(
      tr`Entry for connections`,
      pad(
        facts([
          [tr`Internal address`, html`<code>${now.listen}</code>`],
          [tr`Port`, trHtml`<code>${now.port}</code>, <code>${now.port + 1}</code>`],
        ]),
        html`<p class="soft small">${PORTS}</p>`,
      ),
      careful(
        tr`Disable`,
        tr`The ports close at once, and tasks running on members' computers stop. The pairings are kept.`,
        press('computers-off', tr`Disable`, { kind: 'no mini' }),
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
    tr`Entry for connections`,
    pad(
      html`<p class="soft">${tr`Once enabled, two ports are open on the internal address you choose for members' computers to connect to. Only paired computers can connect.`}</p>`,
      form(
        'computers-on',
        tr`Enabling`,
        html`<div class="line">${select(
          'listen',
          tr`Internal address`,
          here.map((a) => [a, a]),
        )}${field('port', tr`Port`, { type: 'number', value: String(COMPUTER_PORT), required: true })}${button(tr`Enable`)}</div>`,
      ),
    ),
  );
}

const state = (c: Paired) =>
  Date.now() - c.seenAt < SEEN_MS ? chip('ok', tr`Connected`) : chip('off', tr`Not connected`);

const dropButton = (c: Paired) =>
  careful(
    tr`Unpair`,
    tr`It is disconnected at once, and tasks running on this computer stop. It has to be paired again before it can be used.`,
    press('computer-drop', tr`Unpair`, { kind: 'no mini', with: { id: c.id } }),
  );

/** The computers a member has connected, on the member's page; not shown if there are none. */
export function computersCard(w: Web, m: Member): Html | false {
  const mine = new ComputerStore(w.state.db).all().filter((c) => `${c.owner.channel}:${c.owner.id}` === m.key);
  if (!mine.length) return false;
  const lines = mine.map((c) => [
    html`<b>${c.name}</b><div class="soft small">${c.system}</div>`,
    state(c),
    stamp(c.pairedAt),
    dropButton(c),
  ]);
  return card(tr`Connected computers`, table([tr`Computer`, tr`Status`, tr`Paired at`, ''], lines, ''));
}

export const computersPage: View = (w): Screen => {
  const why = unsupported(w);
  const base = {
    title: tr`Members' computers`,
    at: 'computers',
    lead: tr`Members can connect their own computers on the internal network and have the agent run tasks on them. Each computer is only for its owner.`,
  };
  if (why) return { ...base, body: block(empty(tr`The present configuration does not support this`, why)) };
  const store = new ComputerStore(w.state.db);
  const names = new Names(w);
  const on = !!settingsOf(w)?.computers;
  const paired = store
    .all()
    .map((c) => [
      names.person(`${c.owner.channel}:${c.owner.id}`),
      html`<b>${c.name}</b><div class="soft small">${c.system}</div>`,
      state(c),
      stamp(c.pairedAt),
      dropButton(c),
    ]);
  const allowed = store
    .people()
    .filter((p) => p.state === 'allowed')
    .map((p) => [
      names.person(p.person),
      names.link(p.by),
      stamp(p.at),
      careful(
        tr`Withdraw`,
        tr`The member's computers are unpaired as well, and running tasks stop. Connecting again needs a new approval.`,
        press('computer-revoke', tr`Withdraw`, { kind: 'no mini', with: { who: p.person } }),
      ),
    ]);
  const how = on
    ? tr`Members start by sending the bot "connect my computer" in a private chat.`
    : tr`Once enabled, members start by sending the bot "connect my computer" in a private chat.`;
  return {
    ...base,
    body: html`${entryCard(w)}
${card(tr`Paired computers`, table([tr`Member`, tr`Computer`, tr`Status`, tr`Paired at`, ''], paired, empty(tr`No computers yet`, how)))}
${card(tr`Members who can connect computers`, table([tr`Member`, tr`Approved by`, tr`Approved at`, ''], allowed, empty(tr`No members yet`, tr`When a member asks for the first time, the bot asks the admins for approval in a private chat. Admins themselves need no approval.`)))}`,
  };
};

export const computerActs: Record<string, Act> = {
  'computers-on': (w, f) => {
    const [listen, port] = [f.get('listen'), Number(f.get('port'))];
    const why = unsupported(w);
    if (why) return { bad: why };
    // Only what is listed on the page, so an address on the internet cannot be entered (INV-18).
    if (!insideAddresses().includes(listen)) return { bad: tr`Choose an internal address of this server.` };
    const clash = portProblem(w, 'computers', { listen, port });
    if (clash) return { bad: clash };
    change(w, { computers: { listen, port } });
    return { good: tr`Enabled.` };
  },
  'computers-off': (w) => {
    change(w, { computers: undefined });
    return { good: tr`Disabled.` };
  },
  'computer-drop': (w, f) => {
    new ComputerStore(w.state.db).remove(f.get('id'), cliUser());
    return { good: tr`Unpaired.` };
  },
  'computer-revoke': (w, f) => {
    new ComputerStore(w.state.db).revoke(f.get('who'), cliUser());
    return { good: tr`Withdrawn; the member's computers were unpaired.` };
  },
};
