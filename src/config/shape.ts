// Shared by the checks of the settings file: which fields are unknown, and that addresses are http(s) without a
// password.
import { tr } from '../lang/index.ts';
export type Shape = Record<string, unknown>;

/**
 * The unknown fields in each checked object. They do not make the settings invalid: a newer version may have written
 * them, and after a rollback the service must still start and save.
 */
const strange = new WeakMap<object, string[]>();

export function only(v: Shape, known: string[]) {
  strange.set(
    v,
    Object.keys(v).filter((k) => !known.includes(k)),
  );
}

const isShape = (v: unknown): v is Shape => !!v && typeof v === 'object' && !Array.isArray(v);

/** All unknown fields in checked settings, written like `feishu.xx` or `bots.0.xx`. */
export function strangeIn(v: unknown, at = ''): string[] {
  if (!v || typeof v !== 'object') return [];
  const odd = strange.get(v) ?? [];
  return Object.entries(v).flatMap(([k, x]) => (odd.includes(k) ? [`${at}${k}`] : strangeIn(x, `${at}${k}.`)));
}

/**
 * Carries the unknown fields in from over to the same place in to. same: which entries of two lists are the same one.
 */
export function carryStrange<T>(from: unknown, to: T, same: (a: unknown, b: unknown) => boolean): T {
  if (Array.isArray(from) && Array.isArray(to)) {
    return to.map((x) =>
      carryStrange(
        from.find((f) => same(f, x)),
        x,
        same,
      ),
    ) as T;
  }
  if (!isShape(from) || !isShape(to)) return to;
  const odd = strange.get(from) ?? [];
  const kept = Object.entries(to).map(([k, x]) => [k, odd.includes(k) ? x : carryStrange(from[k], x, same)]);
  return Object.fromEntries([...odd.map((k) => [k, from[k]]), ...kept]) as T;
}

export function section(v: unknown, name: string, known: string[]): Shape {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(tr`${name} must be an object.`);
  only(v as Shape, known);
  return v as Shape;
}

export function httpUrl(v: unknown, name: string): string {
  const ok = typeof v === 'string' && /^https?:$/.test(URL.canParse(v) ? new URL(v).protocol : '');
  if (!ok) throw new Error(tr`${name} must be an address starting with http or https.`);
  const u = new URL(v as string);
  if (u.username || u.password)
    throw new Error(tr`${name} must not contain a user name and password; use team-harness key set for credentials.`);
  return v as string;
}
