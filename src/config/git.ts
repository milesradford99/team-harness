// Runs git on the service's own bare repositories: the Harness repository (D-58) and mirrors of business repositories
// (D-60). The service is outside the sandbox and holds credentials, so:
// - only low-level commands are used and nothing is checked out: links in a repository never reach the disk, let alone
//   point to the service's files;
// - neither the system's nor the user's git settings are read and no hooks run; the exception is a repository without a
//   connected credential in direct mode, which is fetched with the git login on this machine;
// - the credential goes into http.<address>.extraHeader in environment variables by repository address, never into the
//   command line or the repository's settings.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import { tr } from '../lang/index.ts';
import { machineLogin } from './machine-git.ts';

export interface GitOptions {
  /** Where the bare repository is; created if missing. */
  dir: string;
  /** The service's data directory, where the combined CA file goes. */
  dataDir: string;
  url: string;
  /**
   * The authorization header for url, fetched every time so that changing the credential needs no restart; undefined
   * means none.
   */
  header: () => Header | Promise<Header>;
  /** Uses this machine's own git settings and login (direct mode without a connected credential, D-86). */
  machine?: boolean;
}

type Header = [string, string] | undefined;

export interface RunOptions {
  input?: string | Buffer;
  env?: Record<string, string>;
  timeoutMs?: number;
}

const TIMEOUT_MS = 60_000;

export class Git {
  readonly dir: string;
  readonly #o: GitOptions;
  #ready = false;

  constructor(o: GitOptions) {
    // This address is told to the agent unchanged, so it must not contain a credential.
    if (/^\w+:\/\/[^/]*@/.test(o.url))
      throw new Error(tr`The repository address must not contain credentials; use team-harness key set instead.`);
    this.dir = o.dir;
    this.#o = o;
  }

  async run(args: string[], o: RunOptions = {}): Promise<Buffer> {
    if (!this.#ready) {
      this.#ready = true;
      if (!existsSync(join(this.dir, 'HEAD'))) {
        mkdirSync(this.dir, { recursive: true });
        await this.#exec(['init', '-q', '--bare', this.dir], {});
      }
    }
    return this.#exec(['--git-dir', this.dir, ...args], o);
  }

  async text(args: string[], o: RunOptions = {}): Promise<string> {
    return (await this.run(args, o)).toString('utf8').trim();
  }

  async #exec(args: string[], o: RunOptions): Promise<Buffer> {
    const base = gitEnv(this.#o, await this.#o.header());
    const limit = o.timeoutMs ?? TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const p = spawn('git', args, { env: { ...base, ...o.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      let err = '';
      const timer = setTimeout(() => p.kill('SIGKILL'), limit);
      p.stdout.on('data', (c: Buffer) => out.push(c));
      p.stderr.on('data', (c: Buffer) => {
        err = (err + c.toString('utf8')).slice(-2000);
      });
      p.on('error', reject);
      p.on('close', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve(Buffer.concat(out));
        else
          reject(
            new Error(
              signal ? tr`git timed out (${limit / 1000} seconds)` : err.trim() || tr`git exit code ${String(code)}`,
            ),
          );
      });
      p.stdin.on('error', () => {});
      p.stdin.end(o.input ?? '');
    });
  }
}

function gitEnv(o: GitOptions, header: Header): Record<string, string> {
  const config: [string, string][] = [
    ['core.hooksPath', '/dev/null'],
    // Repositories in sessions are shared clones that refer to objects in the mirror: removing one would make them
    // report a bad object.
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
    ...(o.machine ? [] : [['credential.helper', ''] as [string, string]]),
  ];
  if (header) {
    const url = new URL(o.url);
    // Sending a credential over plain HTTP means putting it on the wire for anyone to read; the same rule as in the
    // gateway.
    if (url.protocol !== 'https:')
      throw new Error(tr`The address must be https when a credential is used to access the repository.`);
    config.push([`http.${url.origin}/.extraHeader`, `${header[0]}: ${header[1]}`]);
  }
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    ...(o.machine ? machineLogin() : { HOME: o.dataDir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }),
    LANG: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: String(config.length),
  };
  config.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  // If the service itself needs an HTTP proxy to go online, git uses it too.
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy']) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  const extra = process.env.NODE_EXTRA_CA_CERTS;
  if (extra && existsSync(extra) && !o.machine) env.GIT_SSL_CAINFO = caFile(o.dataDir, extra);
  return env;
}

let caReady: string | undefined;

/**
 * git's CA file replaces the default instead of adding to it, so public roots and private CAs are combined into one
 * file, written once per process.
 */
function caFile(dataDir: string, extra: string): string {
  if (caReady) return caReady;
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, 'git-ca.pem');
  writeFileSync(file, `${rootCertificates.join('\n')}\n${readFileSync(extra, 'utf8')}`);
  caReady = file;
  return file;
}
