// The sign-in of this device, and sending a request (D-96). The content is encrypted and decrypted here, so only
// ciphertext travels over the network (INV-20).

import { tr } from '../../lang/index.ts';
import type { Ask, Reply } from '../protocol.ts';
import { answered, asked, hex, ID_BYTES, join, KEY_BYTES, open, random, seal, unhex } from '../seal.ts';
import { useZone } from './text.ts';

interface Login {
  id: string;
  key: string;
}
const SAVED = 'team-harness';
const AGAIN_MS = 500;

/** The service does not know this device: never signed in, expired or signed out. */
export class SignedOut extends Error {}
/** The service cannot be reached. */
export class Offline extends Error {}

/** How far the clock of the service is ahead of this device. */
let skew = 0;
export const now = () => Date.now() + skew;

const saved = (): Login | undefined => JSON.parse(localStorage.getItem(SAVED) ?? 'null') ?? undefined;
export const signedIn = () => !!saved();

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function post(body: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const send = () => fetch('/ask', { method: 'POST', body });
  // Right after coming back from the background the first attempt often fails. Sent twice with the same number, the
  // service only counts it once.
  const r = await send().catch(() =>
    pause(AGAIN_MS)
      .then(send)
      .catch(() => undefined),
  );
  if (!r) throw new Offline(tr`Cannot reach the service. Make sure this device is connected to the company network`);
  if (r.status === 401) throw new SignedOut(tr`You are no longer signed in`);
  if (r.status === 413) throw new Error(tr`The content is too long. Shorten it and try again`);
  if (!r.ok) throw new Offline(tr`The service is not responding for now. Try again later`);
  return new Uint8Array(await r.arrayBuffer());
}

async function talk(login: Login, ask: Ask, have?: string): Promise<Reply> {
  const [id, key] = [unhex(login.id, ID_BYTES), unhex(login.key, KEY_BYTES)];
  if (!id || !key) throw new SignedOut(tr`You are no longer signed in`);
  for (let left = 1; ; left--) {
    const op = hex(random(ID_BYTES));
    const sealed = seal(key, asked(login.id), { op, at: now(), ask, have });
    const reply = open(key, answered(login.id, op), await post(join(id, sealed))) as Reply;
    skew = reply.now - Date.now();
    useZone(reply.zone);
    if (reply.ok || reply.why !== 'clock' || !left) return reply;
  }
}

/** The last answer to a question that is asked again and again, by what it is about. */
const kept = new Map<string, { ask: string; tag: string; value: unknown }>();

/** Asks once and returns the value the service gave; throws if it did not work, with a message for people. */
export async function call<T>(ask: Ask): Promise<T> {
  const login = saved();
  if (!login) throw new SignedOut(tr`Not signed in yet`);
  const question = JSON.stringify([login.id, ask]);
  const old = kept.get(ask.do);
  const mine = old?.ask === question ? old : undefined;
  const reply = await talk(login, ask, mine?.tag);
  // The answer was lost on its way and this was sent again; the earlier one already counted.
  if (!reply.ok && reply.why === 'repeat') return { ok: true, text: tr`Received` } as T;
  if (!reply.ok) throw new Error(reply.text);
  if (!reply.tag) return reply.value as T;
  const value = mine && reply.tag === mine.tag ? mine.value : reply.value;
  kept.set(ask.do, { ask: question, tag: reply.tag, value });
  return value as T;
}

function deviceName(): string {
  const ua = navigator.userAgent;
  const kinds: [RegExp, string][] = [
    [/iPhone/, 'iPhone'],
    [/iPad/, 'iPad'],
    [/Android/, tr`Android phone`],
    [/Mac/, 'Mac'],
    [/Windows/, tr`Windows computer`],
  ];
  const kind = kinds.find(([re]) => re.test(ua))?.[1] ?? tr`Browser`;
  return /Lark|Feishu/i.test(ua) ? tr`${kind} (inside Feishu)` : kind;
}

/** If the address carries a sign-in link, uses it up. Returns what to tell people if they could not be signed in. */
export async function enroll(): Promise<string | undefined> {
  const code = location.hash.slice(1);
  if (!code) return undefined;
  const link: Login = { id: code.slice(0, ID_BYTES * 2), key: code.slice(ID_BYTES * 2) };
  const mine: Login = { id: hex(random(ID_BYTES)), key: hex(random(KEY_BYTES)) };
  const before = saved();
  try {
    const reply = await talk(link, { do: 'enroll', ...mine, name: deviceName() });
    if (!reply.ok) return reply.text;
  } catch (e) {
    if (!(e instanceof SignedOut)) return (e as Error).message;
    // The first attempt may have signed in already, with only the answer lost on its way.
    const reached = await talk(mine, { do: 'list' }).catch(() => undefined);
    if (!reached)
      return drop(
        before
          ? tr`This link is no longer valid; the existing sign-in of this device stays in use`
          : tr`This link is no longer valid`,
      );
  }
  localStorage.setItem(SAVED, JSON.stringify(mine));
  // Only one sign-in per device.
  if (before) await talk(before, { do: 'leave' }).catch(() => undefined);
  return void drop('');
}

/** A key that was used does not stay in the address. */
function drop(words: string) {
  history.replaceState(null, '', '/');
  return words;
}

export async function signOut() {
  await call({ do: 'leave' });
  localStorage.removeItem(SAVED);
}
