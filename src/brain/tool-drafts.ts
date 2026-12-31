// Server-side tools in the Harness repository (D-79): when tools/<name>/ differs from the enabled one, all admins get a
// private card and it takes effect only when an admin clicks (INV-12).
// As with drafts of connection configurations (drafts.ts), what takes effect is the full text stored when the card was
// sent; later changes in the repository do not affect it, and the old one stays in use.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Secrets, ToolFiles } from '../config/index.ts';
import type { Card, CardButton, Identity, PressResult, TextFile } from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import { AccessHistory } from '../policy/index.ts';
import { describeTool, type Level, parseTool, type Tool, ToolStore } from '../tools/index.ts';
import { no, pressedBy } from './access-config.ts';
import { LEVELS, refuseBadTool, ToolAdmin, toolWarnings, writeNote } from './tool-admin.ts';

const PREFIX = 'tool:';
/** If the program has more characters than this it does not fit on a card and is read in the admin console. */
const MAX_SHOWN = 6000;
const MAX_GROUPS = 8;

type Status = 'waiting' | 'applied' | 'rejected' | 'stale' | 'bad';
export interface Draft {
  id: string;
  name: string;
  files: TextFile[];
  /** Which one was enabled when the card was sent; empty if none was. */
  base: string;
  status: Status;
}

export class ToolDrafts {
  readonly #db: DatabaseSync;
  readonly #secrets: Secrets;
  readonly #store: ToolStore;

  constructor(db: DatabaseSync, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
    this.#store = new ToolStore(db);
    db.exec(`CREATE TABLE IF NOT EXISTS tool_drafts (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, files_json TEXT NOT NULL, base TEXT NOT NULL, status TEXT NOT NULL,
      at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), by TEXT
    )`);
  }

  /**
   * Goes through the tools in the repository. ask: new cards for the admins; stale: ones that no longer count. The same
   * one is only asked about once.
   */
  check(tools: ToolFiles[]): { ask: Card[]; stale: Card[] } {
    const seen = tools.flatMap((t) => this.#read(t) ?? []);
    const keep = new Set(seen.map((s) => s.draft.id));
    const stale = this.#select(`status = 'waiting'`)
      .filter((d) => !keep.has(d.id))
      .map((d) => {
        this.#set(d.id, 'stale');
        return closed(
          d,
          tr`This card is no longer valid: the content of the repository or the enabled version has changed`,
        );
      });
    const ask = seen.flatMap(({ draft: d, card }) => {
      const r = this.#db
        .prepare(
          'INSERT INTO tool_drafts (id, name, files_json, base, status) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
        )
        .run(d.id, d.name, JSON.stringify(d.files), d.base, d.status);
      const again = this.#db
        .prepare(`UPDATE tool_drafts SET status = 'waiting' WHERE id = ? AND status = 'stale'`)
        .run(d.id);
      return r.changes || again.changes ? [card()] : [];
    });
    return { ask, stale };
  }

  /** Returns undefined if it is the same as the enabled one. */
  #read({ name, files, problem }: ToolFiles): { draft: Draft; card: () => Card } | undefined {
    const now = this.#store.get(name)?.tool;
    const base = now?.digest ?? '';
    const draft = (status: Status, ...more: unknown[]): Draft => {
      const id = createHash('sha256')
        .update(JSON.stringify([name, files, base, ...more]))
        .digest('hex')
        .slice(0, 16);
      return { id, name, files, base, status };
    };
    try {
      if (problem) throw new Error(problem);
      const t = parseTool(name, files);
      refuseBadTool(this.#db, t);
      if (t.digest === base) return undefined;
      const d = draft('waiting');
      return { draft: d, card: () => this.#card(d, t, now) };
    } catch (e) {
      const why = (e as Error).message.slice(0, 500);
      const d = draft('bad', why);
      return {
        draft: d,
        card: () => closed(d, tr`Cannot be enabled: ${why}. You will be asked again once it is corrected`, 'failed'),
      };
    }
  }

  #card(d: Draft, t: Tool, now: Tool | undefined): Card {
    const changed = now ? changesOf(now, t) : [];
    return {
      id: PREFIX + d.id,
      tone: 'waiting',
      title: now ? tr`Confirm the update of the tool ${d.name}` : tr`Confirm enabling the tool ${d.name}`,
      lines: [
        now
          ? tr`tools/${d.name}/ in the Harness repository has changed. The current version stays in use until this is confirmed.`
          : tr`tools/${d.name}/ was added to the Harness repository. Once confirmed, it is enabled as shown on this card.`,
        tr`The program runs in a sandbox of its own and can only use the credentials and reach the addresses below.`,
        ...writeNote(t),
        ...toolWarnings(this.#db, this.#secrets, t),
      ],
      panels: [
        ...(changed.length ? [{ title: tr`Changes`, lines: changed }] : []),
        { title: tr`Declaration`, lines: describeTool(t) },
        ...sourcePanels(t.files, d.id),
      ],
      buttons: [...(now ? [update] : choose), { label: tr`Reject`, value: 'reject' }],
    };
  }

  /** Returns undefined if it is not a card for a tool. */
  press(card: string, button: string, by: Identity): PressResult | undefined {
    if (!card.startsWith(PREFIX)) return undefined;
    const who = pressedBy(this.#db, by);
    if (typeof who !== 'string') return who;
    const id = card.slice(PREFIX.length);
    if (button.startsWith('group:')) return this.#allow(id, button.slice('group:'.length), who, by.name);
    return this.decide(id, button, who, by.name);
  }

  /**
   * An admin has decided, on the card or with a button in the admin console. who: the person, name: the name shown on
   * the card.
   */
  decide(id: string, button: string, who: string, name: string): PressResult {
    const d = this.#select('id = ?', id)[0];
    if (!d) return no(tr`Not applied: the tool does not exist`);
    if (d.status !== 'waiting') return no(tr`Not applied: ${STATUS[d.status]}`);
    if (button === 'reject') {
      this.#set(d.id, 'rejected', who);
      return { ok: true, text: tr`Rejected`, card: closed(d, tr`${name} rejected; this version was not enabled`) };
    }
    if (!['all', 'named', 'update'].includes(button)) return no(tr`This action does not exist`);
    if ((this.#store.get(d.name)?.tool.digest ?? '') !== d.base)
      return no(tr`Not applied: the current version has changed; you will be asked again`);
    try {
      new ToolAdmin(this.#db, who).enable(
        parseTool(d.name, d.files),
        button === 'update' ? undefined : (button as Level),
      );
    } catch (e) {
      return no(tr`Not applied: ${(e as Error).message}`);
    }
    this.#set(d.id, 'applied', who);
    return { ok: true, text: tr`In effect`, card: this.#done(d, tr`${name} approved; effective immediately`) };
  }

  /** The groups are chosen on the same card after enabling. */
  #allow(id: string, group: string, who: string, name: string): PressResult {
    const d = this.#select('id = ?', id)[0];
    const now = d && this.#store.get(d.name);
    if (d?.status !== 'applied' || !now || now.level !== 'named')
      return no(tr`Not applied: set this under "External tools" in the admin console`);
    if (!this.#groups().some((g) => g.key === group)) return no(tr`Not applied: this group is not enabled`);
    new ToolAdmin(this.#db, who).allow(d.name, group);
    return {
      ok: true,
      text: tr`In effect`,
      card: this.#done(d, tr`${name} changed the groups that can use it; effective immediately`),
    };
  }

  #done(d: Draft, text: string): Card {
    const now = this.#store.get(d.name);
    const card = closed(d, text, 'done');
    if (!now || now.level === 'all')
      return { ...card, lines: [text, tr`Available to: ${now ? LEVELS[now.level] : tr`none`}`] };
    const all = this.#groups();
    const has = new ToolAdmin(this.#db, 'brain').groups(d.name);
    const names = has.map((k) => all.find((g) => g.key === k)?.name ?? k);
    const rest = all.filter((g) => !has.includes(g.key)).slice(0, MAX_GROUPS);
    return {
      ...card,
      lines: [
        text,
        tr`Groups that can use it: ${names.join(tr`, `) || tr`none named yet; choose below or under "External tools" in the admin console`}`,
      ],
      buttons: rest.map((g) => ({ label: tr`Allow ${g.name}`, value: `group:${g.key}` })),
    };
  }

  /** The groups that are enabled. */
  #groups() {
    const history = new AccessHistory(this.#db);
    const open = history.current().filter((e) => e.relation === 'reader' && e.object === 'set:business');
    return open.map((e) => e.subject.slice('group:'.length)).map((key) => ({ key, name: history.nameOf(key) }));
  }

  /** The full text of one waiting for confirmation, shown in the admin console. */
  waiting = (): Draft[] => this.#select(`status = 'waiting'`);

  read = (d: Draft): Tool => parseTool(d.name, d.files);

  /** What changed compared with the one in use; empty for a new tool. */
  changes(d: Draft): string[] {
    const now = this.#store.get(d.name)?.tool;
    return now ? changesOf(now, parseTool(d.name, d.files)) : [];
  }

  #select(where: string, ...params: string[]): Draft[] {
    const rows = this.#db.prepare(`SELECT * FROM tool_drafts WHERE ${where} ORDER BY at`).all(...params);
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      files: JSON.parse(String(r.files_json)) as TextFile[],
      base: String(r.base),
      status: r.status as Status,
    }));
  }

  #set(id: string, status: Status, by?: string) {
    this.#db.prepare('UPDATE tool_drafts SET status = ?, by = ? WHERE id = ?').run(status, by ?? null, id);
  }
}

const STATUS: Record<Status, string> = {
  waiting: tr`waiting for confirmation`,
  applied: tr`already approved`,
  rejected: tr`already rejected`,
  stale: tr`this card is no longer valid`,
  bad: tr`the tool is not valid`,
};

const choose: CardButton[] = [
  {
    label: tr`Enable (all groups)`,
    value: 'all',
    style: 'primary',
    confirm: tr`All enabled groups and private chats can use its read actions. Write actions still need access or an approval.`,
  },
  {
    label: tr`Enable (only the groups named)`,
    value: 'named',
    confirm: tr`After enabling it, choose the groups that may use it. Other groups and private chats cannot.`,
  },
];
const update: CardButton = {
  label: tr`Approve the update`,
  value: 'update',
  style: 'primary',
  confirm: tr`Switches to this version at once; the groups that can use it stay the same.`,
};

function changesOf(a: Tool, b: Tool): string[] {
  const [was, now] = [describeTool(a), describeTool(b)];
  const text = (t: Tool, path: string) => t.files.find((f) => f.path === path)?.content;
  const paths = [...new Set([...a.files, ...b.files].map((f) => f.path))];
  const files = paths.flatMap((p) => {
    const [x, y] = [text(a, p), text(b, p)];
    if (x === y) return [];
    return [x === undefined ? tr`New file: ${p}` : y === undefined ? tr`Removed file: ${p}` : tr`Changed file: ${p}`];
  });
  return [
    ...was.filter((l) => !now.includes(l)).map((l) => tr`Removed ${l}`),
    ...now.filter((l) => !was.includes(l)).map((l) => tr`Added ${l}`),
    ...files,
  ];
}

/** The whole program apart from the declaration; if it is too long, says where to read it. */
function sourcePanels(files: TextFile[], id: string): Card['panels'] {
  const code = files.filter((f) => f.path !== 'tool.json');
  if (!code.length) return [];
  const size = code.reduce((n, f) => n + f.content.length, 0);
  if (size > MAX_SHOWN) {
    const names = code.map(
      (f) => tr`${f.path} (${f.content.split('\n').length} ${plural(f.content.split('\n').length, 'line')})`,
    );
    return [
      {
        title: tr`Program`,
        lines: [
          tr`It is too long to show here. Read all of it under "External tools" in the admin console, number ${id}.`,
          ...names,
        ],
      },
    ];
  }
  return code.map((f) => ({ title: tr`Program ${f.path}`, lines: f.content.trimEnd().split('\n') }));
}

const closed = (d: Draft, text: string, tone: Card['tone'] = 'info'): Card => ({
  id: PREFIX + d.id,
  tone,
  title: tr`Tool ${d.name}`,
  lines: [text],
  panels: [],
  buttons: [],
});
