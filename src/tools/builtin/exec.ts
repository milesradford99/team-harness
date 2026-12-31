// Turns into the downloaded official command line itself: its output and exit code are used directly, without a process
// in between.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tr } from '../../lang/index.ts';

const paths = () => (process.env.PATH ?? '').split(delimiter);

/** Looks for a program in PATH; those downloaded by the platform come first. */
export const find = (name: string) =>
  paths()
    .map((d) => join(d, name))
    .find((f) => existsSync(f));

/** The directories the downloaded packages were unpacked to. */
export const having = (file: string) => paths().filter((d) => existsSync(join(d, file)));

/**
 * Command lines written in Python bring their own root certificates and ignore the system's. When the machine is behind
 * a company proxy (NODE_EXTRA_CA_CERTS is set),
 * appends the company's CA to theirs. Nothing to do if it is not set.
 */
export function rootsWith(own: string): string | undefined {
  const { NODE_EXTRA_CA_CERTS: extra, HOME = '' } = process.env;
  if (!extra || !existsSync(extra) || !existsSync(own)) return undefined;
  const all = join(HOME, 'roots.pem');
  writeFileSync(all, `${readFileSync(own, 'utf8')}\n${readFileSync(extra, 'utf8')}`);
  return all;
}

export function become(name: string, args: string[], env: Record<string, string>, missing = tr`${name} was not found`) {
  const file = find(name);
  if (!file) {
    console.error(missing);
    process.exit(1);
  }
  process.execve?.(file, [name, ...args], { ...process.env, ...env });
}
