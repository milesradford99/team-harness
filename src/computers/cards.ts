// Cards about computers: asking an admin to approve, the command for the owner, comparing the numbers, and whether a
// task may use one. They state the facts; names reported by computers have been cleaned.
import type { Card, Identity, TicketNotice } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Pending } from './pairing.ts';
import { keyOf, type Paired } from './store.ts';

/** When a card starting with `use:` has a result, the session layer lets the waiting turn go on (session/access.ts). */
export const useCard = (sessionKey: string) => `use:computer:${sessionKey}`;

const card = (id: string, tone: Card['tone'], title: string, lines: string[] = []): Card => ({
  ...{ id, tone, title, lines },
  ...{ panels: [], buttons: [] },
});

export const allowCard = (who: Identity): Card => ({
  ...card(`computer:allow:${keyOf(who)}`, 'waiting', tr`${who.name} asks to connect their own computer`, [
    tr`Once approved, ${who.name} can pair their own computer with the bot, and agents run commands, read and write files and control the screen on it.`,
    tr`Only ${who.name} can use this computer. It can be revoked at any time under "Members' computers" in the admin console.`,
  ]),
  buttons: [
    { label: tr`Approve`, value: 'yes', style: 'primary' },
    { label: tr`Reject`, value: 'no', style: 'danger' },
  ],
});
export const allowedCard = (person: string, name: string, by: string, yes: boolean): Card =>
  card(
    `computer:allow:${person}`,
    yes ? 'done' : 'info',
    yes
      ? tr`${by} approved the request of ${name} to connect their own computer`
      : tr`${by} rejected the request of ${name} to connect their own computer`,
    [
      yes
        ? tr`The command for connecting is sent to ${name} in a private message. It can be revoked at any time under "Members' computers" in the admin console.`
        : tr`${name} is told the result in a private message and can ask again when needed.`,
    ],
  );
/** Tells the person who asked. */
export const refusedCard = (person: string): Card =>
  card(`computer:refused:${person}`, 'info', tr`The admin did not approve connecting your computer`, [
    tr`If you still need it, talk to an admin first, then send "connect my computer" again.`,
  ]);

export const inviteCard = (id: string, c: { unix: string; windows: string }): Card => ({
  ...card(`computer:invite:${id}`, 'waiting', tr`Run the command on the computer to connect`),
  answer: [
    tr`**macOS, Linux**: open Terminal, paste it and press Enter.`,
    `\`\`\`sh\n${c.unix}\n\`\`\``,
    tr`**Windows**: open PowerShell, paste it and press Enter.`,
    `\`\`\`powershell\n${c.windows}\n\`\`\``,
    tr`The command is valid for 10 minutes and works only once; do not forward it. The first run downloads about 200 MB.`,
  ].join('\n\n'),
});

export const confirmCard = (p: Pending): Card => ({
  ...card(`computer:pair:${p.id}`, 'waiting', tr`Confirm the pairing: ${p.name}`, [
    tr`Compare the number: ${p.number.slice(0, 3)} ${p.number.slice(3)}`,
    tr`System: ${p.system}`,
    tr`Make sure the computer shows the same number. If this is not you, click "Reject".`,
  ]),
  buttons: [
    { label: tr`Confirm the pairing`, value: 'yes', style: 'primary' },
    { label: tr`Reject`, value: 'no', style: 'danger' },
  ],
});

export const pairedCard = (id: string, c: Paired): Card =>
  card(`computer:pair:${id}`, 'done', tr`Paired: ${c.name}`, [
    tr`While the connection window on the computer is open, you can have me use this computer here. Each task asks for your confirmation before using it for the first time.`,
    c.system === 'Windows'
      ? tr`Closing the window disconnects it. To connect again, double-click "Team Harness" on the desktop; it need not be paired again.`
      : tr`Closing the window disconnects it. To connect again, run \`~/.team-harness-computer/connect.command\` in a terminal; it need not be paired again.`,
  ]);
export const notPairedCard = (id: string, why: string): Card =>
  card(`computer:pair:${id}`, 'info', why, [
    tr`This pairing is no longer valid. If you still need it, send "connect my computer" again.`,
  ]);
export const lapsedCard = (id: string): Card =>
  card(`computer:invite:${id}`, 'info', tr`This command is no longer valid`, [
    tr`If you still need it, send "connect my computer" again.`,
  ]);
export const usedCard = (id: string): Card =>
  card(`computer:invite:${id}`, 'done', tr`The command was used`, [
    tr`The computer received the command and shows a number on its screen. Compare it with the card "Confirm the pairing" below, and click "Confirm the pairing" if they match.`,
  ]);

const STOP = tr`You can stop the task or close the connection window on the computer at any time.`;

/** When a task uses this computer for the first time, its owner confirms it. */
export function useNotice(sessionKey: string, task: string, c: Paired): TicketNotice {
  const lines = [
    tr`If you allow it, the agent can run commands, read and write files and control the screen on this computer as you. This applies to this task for 24 hours.`,
    STOP,
  ];
  return {
    title: tr`Waiting for you to allow the use of the computer "${c.name}"`,
    lines: [],
    people: [keyOf(c.owner)],
    card: {
      ...card(useCard(sessionKey), 'waiting', tr`The task "${task}" needs to use the computer "${c.name}"`, lines),
      buttons: [
        { label: tr`Allow`, value: 'yes', style: 'primary' },
        { label: tr`Do not allow`, value: 'no' },
      ],
    },
  };
}
export const useDecided = (sessionKey: string, c: Paired, yes: boolean): Card =>
  yes
    ? card(useCard(sessionKey), 'done', tr`This task may use your computer`, [
        tr`${c.owner.name} allowed the use of the computer "${c.name}", and the task continues. This applies to this task for 24 hours.`,
        STOP,
      ])
    : card(useCard(sessionKey), 'info', tr`This task may not use your computer`, [
        tr`${c.owner.name} did not allow the use of the computer "${c.name}", so the task does nothing on it. If it is needed after all, say so in the thread of the task, and you will be asked again.`,
      ]);
