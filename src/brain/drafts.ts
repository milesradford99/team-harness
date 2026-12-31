// Drafts of connection configurations in the Harness repository (D-57): when access/<name>.json differs from what is in
// effect, all admins get a private card showing the differences,
// and it takes effect only when an admin clicks (INV-12). What takes effect is exactly what the card showed: the
// content is stored in the database when the card is sent, and later changes in the repository do not affect it.
// The differences, the results of the attack cases and where credentials would be sent are written by the code from the
// facts, not taken from descriptions in the repository.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Secrets } from '../config/index.ts';
import type { Card, CardButton, Identity, PressResult, TextFile } from '../contracts/index.ts';
import { configOf, createSystems, diffSystem, parseSystem, probe, type SystemConfig } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import { describe, keyNames, no, pressedBy, refuseBad, superuserProblem, useSystem } from './access-config.ts';

/**
 * If the differences have more characters than this they do not fit on a card, and the admin is asked to read them in
 * full in the admin console before clicking.
 */
const MAX_DIFF = 6000;
const PREFIX = 'draft:';

type Status = 'waiting' | 'applied' | 'rejected' | 'stale' | 'bad';
interface Draft {
  id: string;
  name: string;
  /** Missing if the draft cannot be understood. */
  config: SystemConfig | undefined;
  base: SystemConfig | undefined;
  status: Status;
}

const json = (c: SystemConfig | undefined) => (c ? JSON.stringify(c) : null);
const same = (a: SystemConfig | undefined, b: SystemConfig) => !!a && !diffSystem(a, b).length;

export class Drafts {
  readonly #db: DatabaseSync;
  readonly #secrets: Secrets;
  readonly #systems;

  constructor(db: DatabaseSync, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
    this.#systems = createSystems(db);
    db.exec(`CREATE TABLE IF NOT EXISTS access_drafts (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, config_json TEXT, base_json TEXT, status TEXT NOT NULL,
      at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), by TEXT
    )`);
  }

  /**
   * Goes through the drafts in the repository. ask: new cards for the admins; stale: ones that no longer count, whose
   * cards are replaced. The same draft is only asked about once.
   */
  check(files: TextFile[]): { ask: Card[]; stale: Card[] } {
    const seen = files.flatMap((f) => this.#read(f) ?? []);
    const keep = new Set(seen.map((s) => s.draft.id));
    const stale = this.#waiting()
      .filter((d) => !keep.has(d.id))
      .map((d) => {
        this.#set(d.id, 'stale');
        return closed(d, tr`This card is no longer valid: the draft or the configuration in effect has changed`);
      });
    const ask = seen.flatMap(({ draft, card }) => {
      const r = this.#db
        .prepare(
          'INSERT INTO access_drafts (id, name, config_json, base_json, status) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
        )
        .run(draft.id, draft.name, json(draft.config), json(draft.base), draft.status);
      // If it is changed back to one that had lapsed, it is asked about again; one that was declined is not.
      const again = this.#db
        .prepare(`UPDATE access_drafts SET status = 'waiting' WHERE id = ? AND status = 'stale'`)
        .run(draft.id);
      return r.changes || again.changes ? [card()] : [];
    });
    return { ask, stale };
  }

  /** Returns undefined if it is the same as what is in effect. */
  #read(f: TextFile): { draft: Draft; card: () => Card } | undefined {
    const name = /^access\/([a-z][a-z0-9-]*)\.json$/.exec(f.path)?.[1];
    if (!name) return undefined;
    const now = this.#systems.get(name);
    const base = now && configOf(now);
    try {
      const c = parseSystem(JSON.parse(f.content));
      if (c.name !== name)
        throw new Error(tr`The file name (${name}) does not match name in the configuration (${c.name})`);
      // If the account is known to be a super account, it counts as one even if the draft does not say so.
      const config = base?.superuser ? { ...c, superuser: true } : c;
      refuseBad(config);
      if (same(base, config)) return undefined;
      const refused = this.#refused(config);
      // Once a missing condition is met (such as an owner for the credential), the number changes and it is asked about
      // again.
      const draft: Draft = { id: idOf(name, config, base, refused), name, config, base, status: 'waiting' };
      return { draft, card: () => this.#card(draft, config, refused) };
    } catch (e) {
      const draft: Draft = { id: idOf(name, f.content, base), name, config: undefined, base, status: 'bad' };
      const why = (e as Error).message.slice(0, 300);
      return {
        draft,
        card: () =>
          closed(draft, tr`The draft is not valid: ${why}. Once it is corrected, you will be asked again`, 'failed'),
      };
    }
  }

  /**
   * Those waiting for an admin to confirm, for the admin console: with all changes, not limited by the length of a card
   * (D-112).
   */
  waiting = (): Card[] =>
    this.#waiting().flatMap((d) => (d.config ? this.#card(d, d.config, this.#refused(d.config), true) : []));

  /** What a super account still lacks; it cannot be connected. */
  #refused = (c: SystemConfig) => (c.superuser ? superuserProblem(c, this.#secrets, probe(c)) : undefined);

  #card(d: Draft, c: SystemConfig, refused: string | undefined, whole = false): Card {
    const diff = diffSystem(d.base, c);
    const leaks = probe(c);
    const tooLong = !whole && !fits(diff);
    const machine = tr`There are too many changes to show on this card. Read all of them in the overview of the admin console and decide there.`;
    return {
      id: PREFIX + d.id,
      tone: 'waiting',
      title: d.base ? tr`Confirm the change to the configuration of ${d.name}` : tr`Confirm connecting ${d.name}`,
      lines: [
        tr`access/${d.name}.json in the Harness repository differs from the configuration in effect. Once confirmed, what is shown here takes effect.`,
        ...this.#warnings(d, c),
        ...(leaks.length ? leaks.map((l) => tr`Attack case not blocked: ${l}`) : [tr`All attack cases are blocked`]),
        ...(refused ? [refused] : []),
        ...(tooLong ? [machine] : []),
      ],
      panels: [
        ...(tooLong ? [] : [{ title: tr`All changes (${diff.length})`, lines: diff }]),
        { title: tr`The configuration once in effect`, lines: describe(c, this.#secrets).split('\n') },
      ],
      buttons: refused || tooLong ? [reject] : [...accept(c), reject],
    };
  }

  /** The two things that are easiest to miss and have the worst consequences get their own lines. */
  #warnings(d: Draft, c: SystemConfig): string[] {
    const hosts = c.hosts.filter((h) => !d.base?.hosts.includes(h));
    const keys = keyNames(c);
    const others = this.#systems.list().filter((s) => s.name !== d.name);
    const shared = keys.flatMap((k) =>
      others.filter((s) => keyNames(s).includes(k)).map((s) => tr`${k} (in use by ${s.name})`),
    );
    return [
      ...(hosts.length && keys.length
        ? [tr`Note: the credentials ${keys.join(tr`, `)} will be sent to new hosts: ${hosts.join(tr`, `)}`]
        : []),
      ...(shared.length ? [tr`Note: it uses credentials of other systems: ${shared.join(tr`, `)}`] : []),
      ...(c.superuser ? [tr`This credential is a super account; the list is the only restriction`] : []),
    ];
  }

  /** Returns undefined if it is not a card for a draft. */
  press(card: string, button: string, by: Identity): PressResult | undefined {
    if (!card.startsWith(PREFIX)) return undefined;
    const who = pressedBy(this.#db, by);
    if (typeof who !== 'string') return who;
    const d = this.#get(card.slice(PREFIX.length));
    if (!d) return no(tr`Not applied: the draft does not exist`);
    if (d.status !== 'waiting' || !d.config) return no(tr`Not applied: ${STATUS[d.status]}`);
    if (button === 'reject') {
      this.#set(d.id, 'rejected', who);
      return {
        ok: true,
        text: tr`Rejected`,
        card: closed(d, tr`${by.name} rejected; the configuration was not changed`),
      };
    }
    if (button !== 'apply' && button !== 'superuser') return no(tr`This action does not exist`);
    const now = this.#systems.get(d.name);
    if (JSON.stringify(now && configOf(now)) !== JSON.stringify(d.base)) {
      return no(
        tr`Not applied: the configuration in effect has changed. You will be asked again with the latest differences`,
      );
    }
    const c = button === 'superuser' ? parse(d, { superuser: true }) : d.config;
    const problem = c.superuser && superuserProblem(c, this.#secrets, probe(c));
    if (problem) return no(tr`Not applied: ${problem}`);
    try {
      useSystem(this.#db, c, who, { draft: true, keepOff: true });
    } catch (e) {
      return no(tr`Not applied: ${(e as Error).message}`);
    }
    this.#set(d.id, 'applied', who);
    const off = now?.off ? tr`. ${d.name} is still disabled; enable it in the admin console` : '';
    return {
      ok: true,
      text: tr`In effect`,
      card: closed(d, tr`${by.name} approved; effective immediately${off}`, 'done'),
    };
  }

  #waiting = () => this.#select(`status = 'waiting'`);
  #get = (id: string) => this.#select('id = ?', id)[0];

  #select(where: string, ...params: string[]): Draft[] {
    const rows = this.#db.prepare(`SELECT * FROM access_drafts WHERE ${where}`).all(...params);
    const config = (x: unknown) => (x === null ? undefined : (JSON.parse(String(x)) as SystemConfig));
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      config: config(r.config_json),
      base: config(r.base_json),
      status: r.status as Status,
    }));
  }

  #set(id: string, status: Status, by?: string) {
    this.#db.prepare('UPDATE access_drafts SET status = ?, by = ? WHERE id = ?').run(status, by ?? null, id);
  }
}

const parse = (d: Draft, more: Partial<SystemConfig>) => parseSystem({ ...d.config, ...more });

const STATUS: Record<Status, string> = {
  waiting: tr`waiting to be confirmed`,
  applied: tr`already approved`,
  rejected: tr`already rejected`,
  stale: tr`this card is no longer valid`,
  bad: tr`the draft is not valid`,
};

const reject: CardButton = { label: tr`Reject`, value: 'reject' };

/**
 * Code platforms may not use super accounts; for other systems with a credential it cannot be told, so the admin has to
 * say (D-57).
 */
function accept(c: SystemConfig): CardButton[] {
  const sure = tr`It takes effect as soon as you confirm. What can be accessed is as shown on the card.`;
  const only = tr`This credential is a super account, and the list is the only restriction. If the list is wrong, members with write access may reach things outside it.`;
  if (c.superuser) return [{ label: tr`Approve`, value: 'apply', style: 'danger', confirm: only }];
  if (c.git || c.issue || !c.keys) return [{ label: tr`Approve`, value: 'apply', style: 'primary', confirm: sure }];
  return [
    { label: tr`Approve (ordinary account)`, value: 'apply', style: 'primary', confirm: sure },
    { label: tr`Approve (administrator account)`, value: 'superuser', style: 'danger', confirm: only },
  ];
}

const closed = (d: Draft, text: string, tone: Card['tone'] = 'info'): Card => ({
  id: PREFIX + d.id,
  tone,
  title: tr`The configuration of ${d.name}`,
  lines: [text],
  panels:
    d.config && fits(diffSystem(d.base, d.config)) ? [{ title: tr`Changes`, lines: diffSystem(d.base, d.config) }] : [],
  buttons: [],
});

const fits = (diff: string[]) => diff.join('\n').length <= MAX_DIFF;

const idOf = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
