// Note commands in a thread, and the buttons in the "Noted" panel on cards. The service handles them itself, without an
// agent. Anyone can change a global note, only its group can change a group note, and only its owner can change a
// personal note (D-59).
import type { CardPanel, Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { personSlug, slug } from './format.ts';
import { credit, KIND_NAMES, type Note, openTo, type Shelf } from './shelf.ts';

const HELP = [
  tr`Note commands:`,
  tr`/notes lists notes; /note 3 shows note 3`,
  tr`/note off 3 disables a note, /note on 3 enables it (takes effect in new threads)`,
  tr`/note private 3 limits a note to this group, /note share 3 makes it available to all groups`,
  tr`/note compare 3 answers the original question with and without the note`,
  tr`/note rule 3 turns a note into a team rule and opens a PR`,
].join('\n');

const state = (n: Note) => (n.enabled ? tr`active` : tr`inactive`);

async function list(shelf: Shelf, scope: string, by: Identity): Promise<string> {
  const problem = await shelf.refresh();
  const here = slug(scope);
  const me = personSlug(by);
  const shown = (await shelf.all()).filter((n) => (n.kind === 'person' ? n.owner === me : openTo(n, here)));
  const lines = shown.map(
    (n) => tr`${n.id}. ${n.title}: ${n.description} (${KIND_NAMES[n.kind]}, ${state(n)}, ${credit(n)})`,
  );
  if (problem) lines.unshift(tr`(Cannot reach the Harness repository. Showing the last synced content: ${problem})`);
  return lines.length ? lines.join('\n') : tr`No notes yet. Send "remember that …" in a thread to add one.`;
}

function show(n: Note): string {
  return [
    tr`Note ${n.id}: ${n.title} (${KIND_NAMES[n.kind]}, ${state(n)}, ${credit(n)})`,
    n.body,
    tr`Location: memory branch, ${n.path}`,
  ].join('\n');
}

type Verb = 'on' | 'off' | 'private' | 'share';
const DONE: Record<Verb, string> = {
  on: tr`is enabled and takes effect in new threads`,
  off: tr`is disabled and will not be used in new threads. Threads already started are not affected`,
  private: tr`is now limited to this group. New threads in other groups will not use it. It is still visible in the Harness repository`,
  share: tr`is now global and takes effect in new threads in all groups`,
};

/** What this change should write, or the reason it cannot be made. */
function edit(n: Note, verb: Verb, here: string): Parameters<Shelf['patch']>[2] | string {
  if (verb === 'on') return { enabled: true, approved: true };
  if (verb === 'off') return { enabled: false };
  if (n.kind === 'person') return tr`Note ${n.id} is personal and only applies to its owner.`;
  if (verb === 'share') return { place: { kind: 'global', owner: '' } };
  return n.origin === here
    ? { place: { kind: 'group', owner: here } }
    : tr`Note ${n.id} was not recorded in this group, so it cannot be limited to this group. To disable it, send /note off ${n.id}.`;
}

/** Finds a note by number. Notes of other groups or other people are treated as if they did not exist. */
async function find(shelf: Shelf, id: number, here: string, by: Identity): Promise<Note | undefined> {
  await shelf.refresh();
  const n = await shelf.get(id);
  return n && (n.kind === 'person' ? n.owner === personSlug(by) : openTo(n, here)) ? n : undefined;
}

/** Switches a note on or off, or moves it to another scope, and reports the result. */
async function apply(shelf: Shelf, n: Note, verb: Verb, here: string, by: Identity) {
  const patch = edit(n, verb, here);
  if (typeof patch === 'string') return { ok: false, text: patch };
  try {
    await shelf.patch(n, by, patch, tr`Note ${n.id}: ${verb} (${by.name})`);
  } catch (e) {
    return {
      ok: false,
      text: tr`Cannot save the change: pushing to the Harness repository failed (${(e as Error).message.split('\n').at(-1)}).`,
    };
  }
  return { ok: true, text: tr`Note ${n.id} "${n.title}" ${DONE[verb]}.` };
}

export async function runCommand(shelf: Shelf, text: string, scope: string, by: Identity): Promise<string | undefined> {
  const t = text.trim();
  if (/^\/notes$/i.test(t)) return list(shelf, scope, by);
  if (!/^\/note(\s|$)/i.test(t)) return undefined;
  const m = /^\/note\s+(?:(on|off|private|share)\s+)?(\d+)$/i.exec(t);
  if (!m) return HELP;
  const here = slug(scope);
  const n = await find(shelf, Number(m[2]), here, by);
  if (!n) return tr`Note ${m[2]} does not exist. Send /notes to list all notes.`;
  const verb = m[1]?.toLowerCase() as Verb | undefined;
  return verb ? (await apply(shelf, n, verb, here, by)).text : show(n);
}

const PRESSED: Record<Verb, string> = {
  on: tr`is restored and takes effect in new threads`,
  off: tr`is disabled and will not be used in new threads`,
  private: tr`is now limited to this group`,
  share: tr`is now available to all groups`,
};

/** A button in the "Noted" panel was clicked. */
export async function pressNote(shelf: Shelf, action: string, id: number, scope: string, by: Identity) {
  if (!Object.hasOwn(PRESSED, action)) return { ok: false, text: tr`This action does not exist` };
  const here = slug(scope);
  const n = await find(shelf, id, here, by);
  if (!n)
    return {
      ok: false,
      text: tr`${by.name} cannot change this note: it belongs to another member or no longer exists.`,
    };
  const r = await apply(shelf, n, action as Verb, here, by);
  return r.ok ? { ok: true, text: tr`"${n.title}" ${PRESSED[action as Verb]} (by ${by.name}).` } : r;
}

const button = (n: Note, verb: Verb, label: string) => ({ label, value: `note:${verb}:${n.id}` });

/** A note was recorded: say who can use it, with buttons to undo (D-59). */
export function announce(n: Note, revised: boolean): CardPanel {
  const reach = {
    global: tr`Applies to: all groups`,
    group: tr`Applies to: this group`,
    person: tr`Applies to: tasks started by ${n.author?.name ?? tr`its owner`} only`,
  }[n.kind];
  const buttons = [
    ...(n.kind === 'global' ? [button(n, 'private', tr`This group only`)] : []),
    ...(n.kind === 'group' ? [button(n, 'share', tr`For all groups`)] : []),
    button(n, 'off', tr`Disable`),
  ];
  return {
    title: tr`${revised ? tr`Note updated` : tr`Note recorded`}: ${n.title}`,
    lines: [n.description, tr`${credit(n)}. ${reach}.`],
    buttons,
  };
}

/** A note that was deleted in a thread. */
export const dropped = (n: Note): CardPanel => ({
  title: tr`Note removed: ${n.title}`,
  lines: [tr`This note was deleted in this thread. New threads will not use it.`],
  buttons: [button(n, 'on', tr`Restore`)],
});
