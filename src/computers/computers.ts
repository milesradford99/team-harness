// Connects computers (D-85): who can pair, who is connected, which task may use one, and handing a turn over to a
// computer.
// The entry process only passes bytes along; this recognizes the computer by the fingerprint of its certificate, and
// unknown or unpaired ones are disconnected at once (INV-18).
import type { DatabaseSync } from 'node:sqlite';
import type {
  Card,
  ComputerDesk,
  ComputerJob,
  ComputerPort,
  Identity,
  IdentityKey,
  PressResult,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import {
  allowCard,
  allowedCard,
  confirmCard,
  inviteCard,
  lapsedCard,
  notPairedCard,
  pairedCard,
  refusedCard,
  useDecided,
  usedCard,
  useNotice,
} from './cards.ts';
import { Entry, ownIdentity } from './entry.ts';
import { commands } from './install.ts';
import { Pairing } from './pairing.ts';
import { connectorProgram } from './program.ts';
import { Station, type Wire } from './station.ts';
import { ComputerStore, keyOf } from './store.ts';

const TICK_MS = 2000;
const GRACE_MS = 60_000;

export interface ComputersOptions {
  db: DatabaseSync;
  dataDir: string;
  /** The internal address and port to listen on; the port for pairing is the next one. */
  host: string;
  port: number;
  /** Admins (`channel:id`). */
  admins: () => IdentityKey[];
  /** Who can approve others connecting a computer: admins, and whoever uses the admin console. */
  mayApprove: (who: IdentityKey) => boolean;
  /** Sends a card to several people privately; false if nobody received it. */
  tell: (card: Card, people: IdentityKey[]) => Promise<unknown>;
  /** Replaces this card for everyone who has it. */
  settle: (card: Card) => Promise<unknown>;
  log: (msg: string) => void;
  /** After how long a disconnection counts as final, one minute by default. */
  graceMs?: number;
}

export interface Computers extends ComputerDesk, ComputerPort {
  /** One of the cards from here was clicked; undefined for other cards. */
  press(card: string, button: string, by: Identity): PressResult | undefined;
  /** Starts listening. */
  open(): void;
  close(): void;
}

const no = (text: string): PressResult => ({ ok: false, text });
const GONE = tr`This action is no longer valid`;

class Home implements Computers {
  readonly #o: ComputersOptions;
  readonly #store: ComputerStore;
  readonly #entry: Entry;
  readonly #pairing: Pairing;
  readonly #program = connectorProgram();
  readonly #stations = new Map<string, Station>();
  readonly #wires = new Map<number, { computer: string; wire: Wire }>();
  #timer: NodeJS.Timeout | undefined;
  /** Which certificates are let in now. */
  #allowed: string | undefined;

  constructor(o: ComputersOptions) {
    this.#o = o;
    const { host, port, dataDir, log } = o;
    this.#store = new ComputerStore(o.db);
    const own = ownIdentity(dataDir);
    this.#entry = new Entry({ dataDir, setup: { ...own, host, port }, log });
    this.#pairing = new Pairing({
      ...{ host, port, cert: own.cert, program: this.#program },
      changed: (open) => this.#entry.pairing(open),
      confirm: (p) => {
        this.#show(usedCard(p.id));
        this.#tell(confirmCard(p), [keyOf(p.owner)]);
      },
      lapsed: (id) => {
        this.#show(lapsedCard(id));
        this.#show(notPairedCard(id, tr`The pairing timed out`));
      },
    });
    this.#entry.on('ready', () => {
      this.#allowed = undefined;
      this.#sync();
      this.#entry.pairing(this.#pairing.active);
    });
    this.#entry.on('open', (c, print) => this.#opened(c, print));
    this.#entry.on('data', (c, body) => {
      const w = this.#wires.get(c);
      if (w) this.#stations.get(w.computer)?.data(w.wire, body);
    });
    this.#entry.on('close', (c) => {
      const w = this.#wires.get(c);
      this.#wires.delete(c);
      if (w) this.#stations.get(w.computer)?.closed(w.wire);
    });
    this.#entry.on('http', (request, reply) => this.#pairing.http(request, reply));
    this.#entry.on('gone', (i) => this.#pairing.gone(i));
  }

  open() {
    this.#entry.start();
    this.#timer = setInterval(() => {
      this.#pairing.tick();
      this.#sync();
    }, TICK_MS).unref();
  }

  close() {
    clearInterval(this.#timer);
    this.#entry.close();
  }

  // ---- The session layer ----

  of = (owner: Identity) =>
    this.#store
      .of(keyOf(owner))
      .map(({ id, name, system }) => ({ id, name, system, online: !!this.#stations.get(id)?.online }));

  connect(by: Identity): string {
    const person = keyOf(by);
    const admins = this.#o.admins();
    if (admins.includes(person) || this.#store.permission(person)?.state === 'allowed') {
      this.#invite(by);
      return tr`The card was sent in a private chat, with the command to run on the computer. You will be told once it is paired.`;
    }
    const near = admins.filter((a) => a.startsWith(`${by.channel}:`));
    if (!near.length)
      return tr`Connecting a computer for the first time needs the approval of an admin, but there is no admin yet. Contact whoever deployed the service.`;
    this.#store.permit(person, by.name, 'asked', person);
    this.#tell(allowCard(by), near);
    return tr`Connecting a computer for the first time needs the approval of an admin, who has been notified. Once approved, the next step is sent to you in a private chat.`;
  }

  leave(by: Identity, name: string | undefined, forget: boolean): string {
    const mine = this.of(by);
    const found = name ? mine.filter((c) => c.name === name) : mine;
    const [c] = found;
    if (!c)
      throw new Error(mine.length ? tr`There is no computer named "${name}".` : tr`No computer has been paired yet.`);
    if (found.length > 1)
      throw new Error(tr`Several computers are paired. Say which one: ${mine.map((x) => x.name).join(tr`, `)}.`);
    if (forget) this.#store.remove(c.id, keyOf(by));
    this.#stations.get(c.id)?.drop(tr`The computer was disconnected`, true);
    this.#sync();
    return forget
      ? tr`"${c.name}" is no longer paired, and the tasks running on it were stopped. It has to be paired again before it can be used.`
      : tr`"${c.name}" was disconnected, and the tasks running on it were stopped. It can only be connected again from that computer.`;
  }

  check: ComputerDesk['check'] = ({ sessionKey, title }, id, who) => {
    const c = this.#store.byId(id);
    if (!c) return { ok: false, reason: tr`The computer is no longer paired, so the task cannot go on` };
    if (keyOf(c.owner) !== keyOf(who))
      return { ok: false, reason: tr`The computer "${c.name}" can only be used by ${c.owner.name}` };
    if (!this.#stations.get(id)?.online)
      return {
        ok: false,
        reason: tr`The computer "${c.name}" is not connected. Open "Team Harness" on that computer and try again`,
      };
    const said = this.#store.use(sessionKey, id);
    if (said === 'yes') return { ok: true };
    if (said === 'no') {
      this.#store.forgetUse(sessionKey);
      return { ok: false, reason: tr`You did not allow this task to use the computer "${c.name}"` };
    }
    this.#store.setUse(sessionKey, id, 'asked');
    return {
      ok: false,
      reason: tr`Waiting for the owner of the computer to confirm`,
      notice: useNotice(sessionKey, title, c),
    };
  };

  // ---- The executor ----

  place(id: string, sessionKey: string) {
    const c = this.#store.byId(id);
    const place = c && this.#stations.get(id)?.place(sessionKey);
    return place && { ...place, name: c.name, system: c.system };
  }

  start(id: string, job: ComputerJob) {
    return (this.#stations.get(id) ?? this.#station()).start(job);
  }

  // ---- Cards ----

  press(card: string, button: string, by: Identity): PressResult | undefined {
    const [, kind, id = ''] = /^(computer:allow|computer:pair|use:computer):(.+)$/.exec(card) ?? [];
    if (!kind) return undefined;
    if (button !== 'yes' && button !== 'no') return no(tr`There is no such action`);
    const yes = button === 'yes';
    if (kind === 'computer:allow') return this.#allow(id, yes, by);
    return kind === 'computer:pair' ? this.#paired(id, yes, by) : this.#use(id, yes, by);
  }

  #allow(person: IdentityKey, yes: boolean, by: Identity): PressResult {
    if (!this.#o.mayApprove(keyOf(by))) return no(tr`Nothing changed: only admins can approve`);
    const asked = this.#store.permission(person);
    if (asked?.state !== 'asked') return no(GONE);
    const [channel = '', ...id] = person.split(':');
    const who = { channel, id: id.join(':'), name: asked.name };
    this.#store.permit(person, who.name, yes ? 'allowed' : 'refused', keyOf(by));
    if (yes) this.#invite(who);
    else this.#tell(refusedCard(person), [person]);
    return { ok: true, text: yes ? tr`Approved` : tr`Rejected`, card: allowedCard(person, who.name, by.name, yes) };
  }

  #paired(id: string, yes: boolean, by: Identity): PressResult {
    const computer = this.#pairing.decide(id, by, yes);
    if (computer === 'other') return no(tr`Nothing changed: only the person who asked for the pairing can confirm it`);
    if (!computer) return no(GONE);
    if (!yes) return { ok: true, text: tr`Rejected`, card: notPairedCard(id, tr`The pairing was rejected`) };
    const c = this.#store.add(by, computer);
    this.#sync();
    return { ok: true, text: tr`Paired`, card: pairedCard(id, c) };
  }

  #use(sessionKey: string, yes: boolean, by: Identity): PressResult {
    const c = this.#store.asked(sessionKey);
    if (!c) return no(GONE);
    if (keyOf(c.owner) !== keyOf(by)) return no(tr`Nothing changed: only ${c.owner.name} can confirm`);
    this.#store.setUse(sessionKey, c.id, yes ? 'yes' : 'no');
    const card = useDecided(sessionKey, c, yes);
    return { ok: true, text: yes ? tr`The task may use it now` : tr`Rejected`, card, opened: `computer:${sessionKey}` };
  }

  // ---- Connections ----

  #opened(c: number, print: string) {
    const known = this.#store.all().find((x) => x.fingerprint === print);
    if (!known) return this.#entry.drop(c);
    const wire = { write: (b: Buffer) => this.#entry.write(c, b), drop: () => this.#entry.drop(c) };
    this.#wires.set(c, { computer: known.id, wire });
    let station = this.#stations.get(known.id);
    if (!station) {
      station = this.#station();
      this.#stations.set(known.id, station);
    }
    station.connected(wire);
  }

  /**
   * When the list changes, tells the entry and disconnects unpaired computers right away; connected ones are noted
   * down, which is what the web pages look at.
   */
  #sync() {
    const all = this.#store.all();
    const certs = all.map((c) => c.cert);
    const now = certs.join();
    if (now !== this.#allowed) this.#entry.allow(certs);
    this.#allowed = now;
    const ids = new Set(all.map((c) => c.id));
    for (const [id, s] of this.#stations) {
      s.tick();
      if (s.online && ids.has(id)) this.#store.seen(id, Date.now());
      if (ids.has(id)) continue;
      s.drop(tr`The computer is no longer paired`);
      this.#stations.delete(id);
    }
  }

  #station = () => new Station(this.#program, this.#o.graceMs ?? GRACE_MS, this.#o.log);

  #invite(owner: Identity) {
    const { id, ...invite } = this.#pairing.invite(owner);
    this.#tell(inviteCard(id, commands(invite)), [keyOf(owner)]);
  }

  #tell(card: Card, people: IdentityKey[]) {
    void this.#o.tell(card, people).catch((e: Error) => this.#o.log(tr`Cannot send the private message: ${e.message}`));
  }

  #show(card: Card) {
    void this.#o
      .settle(card)
      .catch((e: Error) => this.#o.log(tr`Cannot update the card in the private chat: ${e.message}`));
  }
}

export const createComputers = (o: ComputersOptions): Computers => new Home(o);
