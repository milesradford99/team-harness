// Credentials: <data directory>/secrets.json, readable only by the service's system account and not encrypted (D-62);
// the sandbox cannot read the data directory.
// Read anew for every use, so changes need no restart. An entry is "value" or {"value": value, "owner": who is
// responsible, "expires": "2027-03-01"}.
import { join } from 'node:path';
import { tr } from '../lang/index.ts';
import { readPrivateJson, writePrivateJson } from './files.ts';
import { LoginFiles } from './login-files.ts';

/**
 * Those the service uses itself. The gateway never gets them: naming them in connection settings has no effect
 * (INV-01).
 */
export const OWN_KEYS: Record<string, string> = {
  model: tr`API key of the model service`,
  harness: tr`Access token of the Harness repository`,
  feishu: tr`App Secret of the Feishu app`,
  'line-isp': tr`ISP password of the network line`,
};

/** The name of a bot's App Secret: feishu for the first, by Feishu app id for the rest (D-88). */
export const feishuKey = (appId?: string): string =>
  appId ? `feishu-${appId.toLowerCase().replace(/^cli_/, '')}` : 'feishu';

/** What a credential used by the service itself is for; undefined if it is not one of those. */
export function ownKey(name: string): string | undefined {
  if (Object.hasOwn(OWN_KEYS, name)) return OWN_KEYS[name];
  const kind = /^(feishu|model)-[0-9a-f]{16}$/.exec(name)?.[1];
  return kind && (kind === 'feishu' ? tr`App Secret of another bot` : OWN_KEYS.model);
}

export interface KeyInfo {
  name: string;
  owner?: string;
  /** The expiry date, YYYY-MM-DD; still valid on that day. */
  expires?: string;
}

/** A PEM private key. */
const PEM = /^-----BEGIN [A-Z ]*PRIVATE KEY-----\n[\w+/=\n]+\n-----END [A-Z ]*PRIVATE KEY-----$/;

type Entry = Omit<KeyInfo, 'name'> & { value: string };

const DAY = 24 * 60 * 60 * 1000;

/** Days until it expires: 0 is today, negative means expired; undefined if no date is given. */
export function daysLeft(k: KeyInfo, now = Date.now()): number | undefined {
  if (k.expires === undefined) return undefined;
  const today = new Date(now).toLocaleDateString('sv-SE');
  return (Date.parse(k.expires) - Date.parse(today)) / DAY;
}

function parseEntry(name: string, v: unknown): Entry {
  if (typeof v === 'string') return { value: v };
  const e = v as Partial<Entry> | null;
  const ok =
    e && typeof e.value === 'string' && [e.owner, e.expires].every((x) => ['undefined', 'string'].includes(typeof x));
  if (!ok)
    throw new Error(
      tr`The format of ${name} in secrets.json is wrong; it must be "value" or {"value": "value", "owner": …, "expires": …}.`,
    );
  return e as Entry;
}

export class Secrets {
  readonly #file: string;
  /** From signing in, stored separately (D-97). */
  readonly logins: LoginFiles;

  constructor(dataDir: string) {
    this.#file = join(dataDir, 'secrets.json');
    this.logins = new LoginFiles(dataDir);
  }

  #load(): Map<string, Entry> {
    return new Map(Object.entries(readPrivateJson(this.#file) ?? {}).map(([k, v]) => [k, parseEntry(k, v)]));
  }

  /** The value. Throws if the file is broken: requests that need the credential fail, but the service does not exit. */
  get(name: string): string | undefined {
    return this.#load().get(name)?.value;
  }

  /** The view for the gateway, without those the service uses itself. */
  forGateway = (name: string): string | undefined => (ownKey(name) ? undefined : this.get(name));

  list(): KeyInfo[] {
    return [...this.#load()].map(([name, { value: _, ...info }]) => ({ name, ...info }));
  }

  set({ name, ...info }: KeyInfo, value: string) {
    if (!/^[a-z][a-z0-9-]*$/.test(name))
      throw new Error(tr`The credential name can only have lowercase letters, digits and hyphens, for example github.`);
    // The value goes into a request header, where line breaks and control characters could turn one header into two.
    // Private keys for issuing (PEM) have several lines, but are only used for signing and never go into a header.
    if (!/^[\x21-\x7e]+$/.test(value) && !PEM.test(value))
      throw new Error(
        tr`The credential is empty or has invalid characters such as spaces or line breaks; check that it was copied completely.`,
      );
    const { expires } = info;
    if (expires !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(expires) && !Number.isNaN(Date.parse(expires)))) {
      throw new Error(tr`The format of the expiry date is wrong; it must be like 2027-03-01.`);
    }
    this.#save(this.#load().set(name, { value, ...info }));
  }

  remove(name: string): boolean {
    const all = this.#load();
    if (!all.delete(name)) return false;
    this.#save(all);
    return true;
  }

  #save(all: Map<string, Entry>) {
    writePrivateJson(this.#file, Object.fromEntries(all));
  }
}
