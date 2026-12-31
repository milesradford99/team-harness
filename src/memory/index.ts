// Notes: the basic unit the team builds together (D-52, D-59). The files live on the memory branch of the Harness
// repository; who taught each one is decided by the service's own records.
// Switching a note on or off simply means whether this session includes it. Disabling a note and comparing with and
// without it are the same operation.
import type { DatabaseSync } from 'node:sqlite';
import type {
  CardPanel,
  HarnessRepo,
  Harvest,
  Harvested,
  NoteBook,
  SessionNote,
  Workspace,
} from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import { announce, dropped, pressNote, runCommand } from './commands.ts';
import { type NoteText, parseDraft, personSlug, renderForSession, sha, slug } from './format.ts';
import { GUIDE, renderIndex, sessionFile } from './guide.ts';
import { Records } from './records.ts';
import { type Change, changed, credit, type Note, openTo, Shelf } from './shelf.ts';

const INDEX = 'MEMORY.md';

/** The number of the newest note that someone taught, or 0. Read-only; works even without a Harness repository. */
export const latestNote = (db: DatabaseSync): number => new Records(db).all().findLast((r) => r.author)?.id ?? 0;

export function createNoteBook(o: {
  db: DatabaseSync;
  repo: HarnessRepo;
  /** The copy was fetched a short while ago, so failing to fetch it again is not worth mentioning. */
  recent?: () => boolean;
}): NoteBook {
  const records = new Records(o.db);
  const shelf = new Shelf(o.repo, records);

  const asSession = (n: Note): SessionNote => ({ file: sessionFile(n), id: n.id, content: renderForSession(n) });

  /**
   * Builds the content for one session: global and group notes, with pick deciding which to include. Personal notes
   * follow the speaker and are supplied separately for each turn.
   */
  async function assemble(pick: (n: Note) => boolean): Promise<{ workspace: Workspace; notes: SessionNote[] }> {
    const rules = await o.repo.rules();
    const notes = (await shelf.all()).filter(pick).map(asSession);
    const files = notes.map((n) => ({ path: n.file, content: n.content }));
    return { workspace: { ...rules, systemAppend: GUIDE, notes: files }, notes };
  }

  /**
   * Refers to a note by number within a group. Notes the group cannot see are treated as missing, so that comparing or
   * writing a rule never leaks another group's content.
   */
  const pick = async (id: number, scope: string) => {
    const n = await shelf.get(id);
    return n && openTo(n, slug(scope)) ? n : undefined;
  };

  return {
    async open(scope) {
      const problem = await shelf.refresh();
      const here = slug(scope);
      const s = await assemble((n) => n.enabled && openTo(n, here));
      return problem && !o.recent?.() ? { ...s, problem } : s;
    },

    async personal(who) {
      const me = personSlug(who);
      return (await shelf.all()).filter((n) => n.enabled && n.kind === 'person' && n.owner === me).map(asSession);
    },

    async index(notes) {
      const all = new Map((await shelf.all()).map((n) => [n.id, n]));
      return renderIndex(notes, (id) => all.get(id));
    },

    signature(ids) {
      const used = ids.flatMap((id) => shelf.peek(id) ?? []);
      if (!used.length) return undefined;
      return tr`Notes used: ${used.map((n) => tr`"${n.title}" (${credit(n)})`).join(tr`, `)}`;
    },

    harvest: (h) => harvest(shelf, h),
    command: (text, scope, by) => runCommand(shelf, text, scope, by),
    press: (action, id, scope, by) => pressNote(shelf, action, id, scope, by),

    async compare(id, scope) {
      await shelf.refresh();
      const n = await pick(id, scope);
      if (!n) return tr`Cannot compare: note ${id} does not exist, or it is personal or belongs to another group.`;
      if (!n.question) return tr`Cannot compare: the original question of note ${id} was not recorded.`;
      const base = (x: Note) => x.id !== id && x.enabled && openTo(x, slug(scope));
      const without = await assemble(base);
      const withIt = await assemble((x) => x.id === id || base(x));
      return { title: n.title, question: n.question, file: sessionFile(n), without, with: withIt };
    },
    saveComparison(id, text) {
      const n = shelf.peek(id);
      if (n) records.saveComparison(id, sha(n.body), text);
    },
    async comparison(id, scope) {
      const n = await pick(id, scope);
      return n && records.comparison(id, sha(n.body));
    },

    async rulePrompt(id, scope, by, comparison) {
      const n = await pick(id, scope);
      if (!n) return undefined;
      // A Harness repository stored on this machine has no PRs; pushing to main takes effect directly (D-87).
      const local = o.repo.url.startsWith('team-harness://');
      return [
        `(Team Harness) ${by.name} wants note ${id} (${credit(n)}) turned into a team rule. Do this in the Harness repository ${o.repo.url}:`,
        local
          ? '1. Clone it into a new directory.'
          : `1. Clone it into a new directory and create the branch rule/note-${id} from the default branch.`,
        '2. Rewrite the note below as a short rule and add it to AGENTS.md in the root, in the language that file is written in. If it has many steps, write it as skills/<name>/SKILL.md instead. Add only this and leave everything else as it is.',
        local
          ? '3. Commit and push to main; if you lack access, an admin is asked for approval automatically. Say in your answer what you added and in which file.'
          : '3. Push the branch, open a PR and give its link in your answer. Leave the merge to others.',
        `4. In the ${local ? 'commit message' : 'PR description'}, say who taught it, and include the comparison below word for word.`,
        '',
        `The note "${n.title}":`,
        n.body,
        '',
        `The comparison (put it in the ${local ? 'commit message' : 'PR description'} as it is):`,
        comparison,
      ].join('\n');
    },
  };
}

/**
 * Compares the note directory before and after: new and changed notes are taken in, deleted ones are disabled, all in
 * one commit. The agent decides what to write; nothing is filtered here.
 */
async function harvest(shelf: Shelf, h: Harvest): Promise<Harvested> {
  const before = new Map(h.before.map((n) => [n.file, n]));
  const after = new Map(before);
  const todo: { change: Change; file: string; content?: string }[] = [];
  for (const f of h.files) {
    if (f.path === INDEX || f.content === before.get(f.path)?.content) continue;
    const draft = parseDraft(f.path, f.content);
    if (!draft.body) continue;
    const id = before.get(f.path)?.id;
    const old = id === undefined ? undefined : await shelf.get(id);
    todo.push({ file: f.path, content: f.content, change: changeFor(h, draft, f.path, old) });
  }
  for (const n of removed(h)) {
    const old = n.id === undefined ? undefined : await shelf.get(n.id);
    if (old?.enabled) todo.push({ file: n.file, change: changed(old, { enabled: false }) });
    else after.delete(n.file);
  }
  const refused = refusedNews(h, after);
  if (!todo.length) return { notes: [...after.values()], news: refused };
  const titles = todo.map((t) => `${t.content === undefined ? tr`disable ` : ''}${t.change.note.title}`).join(tr`, `);
  try {
    const ids = await shelf.write(
      todo.map((t) => t.change),
      h.by,
      tr`Notes: ${titles}\n\nTh-Scope: ${h.scope}\nTh-Commander: ${h.by.channel}:${h.by.id}`,
    );
    const news = todo.map((t, i) => {
      const id = ids[i] as number;
      if (t.content === undefined) after.delete(t.file);
      else after.set(t.file, { file: t.file, id, content: t.content });
      const n = shelf.peek(id);
      if (!n) return [];
      return t.content === undefined ? dropped(n) : announce(n, t.change.id !== undefined);
    });
    return { notes: [...after.values()], news: [...news.flat(), ...refused] };
  } catch (e) {
    return { notes: [...after.values()], news: refused, problem: (e as Error).message };
  }
}

/**
 * Notes in the directory that were not taken in. Each file is reported once; that is recorded in after, and the note is
 * taken in as usual once it is made smaller.
 */
function refusedNews(h: Harvest, after: Map<string, SessionNote>): CardPanel[] {
  const got = new Set(h.files.map((f) => f.path));
  const left = h.names.filter((n) => n.endsWith('.md') && n !== INDEX && !got.has(n));
  const fresh = left.filter((n) => !after.get(n)?.refused);
  for (const file of fresh) after.set(file, { content: '', ...after.get(file), file, refused: true });
  if (!fresh.length) return [];
  return [
    {
      title: tr`${fresh.length} ${plural(fresh.length, 'note')} not recorded`,
      lines: [
        tr`${fresh.join(tr`, `)}: larger than 16 KB, or the file name is not allowed. To keep them, ask the agent to split them into shorter notes.`,
      ],
    },
  ];
}

/**
 * Notes deleted by the agent. If the index or a whole folder is gone, the directory was cleared or replaced rather than
 * pruned, so that does not count.
 */
function removed(h: Harvest): SessionNote[] {
  const has = new Set(h.names);
  if (!has.has(INDEX)) return [];
  const folder = (n: SessionNote) => n.file.replace(/[^/]+$/, '');
  return h.before.filter((n) => !has.has(n.file) && (!folder(n) || has.has(folder(n))));
}

/**
 * An existing note that changed is updated in place: its author stays the same and the editor is recorded. Otherwise it
 * is a new note.
 */
function changeFor(h: Harvest, draft: NoteText & { kind: Note['kind'] }, file: string, old: Note | undefined): Change {
  const { kind: placed, ...text } = draft;
  const kind = placed === 'group' && h.private ? 'global' : placed;
  if (old) {
    const c = changed(old, {});
    const record = { ...c.record, revisedBy: h.by, question: old.question ?? h.question };
    return { ...c, note: { ...text, enabled: old.enabled }, record };
  }
  const origin = slug(h.scope);
  return {
    place: { kind, owner: { global: '', group: origin, person: personSlug(h.by) }[kind] },
    file,
    note: { ...text, enabled: true },
    record: { author: h.by, revisedBy: undefined, origin, question: h.question, touched: false, approved: true },
  };
}
