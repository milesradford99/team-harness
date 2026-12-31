// Chrome for tests (D-93): nothing is downloaded; the one on the machine is placed where the platform looks for it, and
// every URL leads to a fake website on this machine.
//   node test/support/chrome.ts <directory>   for a machine without Chrome (weekly.yml): installs the one that users get
//                                             and prints its path, for the variable CHROME; about 180 MB
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createBrowser } from '../../src/executor/index.ts';

/** The Chrome on this machine; CI machines have one. undefined without it. */
export function anyChrome(): string | undefined {
  if (process.env.CHROME) return process.env.CHROME;
  for (const name of ['google-chrome', 'chromium'])
    try {
      return execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {}
  return undefined;
}

export async function fakeSites(dir: string, answer: RequestListener): Promise<Server> {
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  const subject = ['-subj', '/CN=test', '-days', '2', '-nodes', '-newkey', 'rsa:2048'];
  execFileSync('openssl', ['req', '-x509', ...subject, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, answer);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

/** Places the program so that any website opened in the browser is sites. */
export function placeChrome(dataDir: string, chrome: string, sites: Server) {
  const { file } = createBrowser(dataDir);
  mkdirSync(join(file, '..'), { recursive: true });
  const to = `MAP * 127.0.0.1:${(sites.address() as AddressInfo).port}`;
  writeFileSync(file, `#!/bin/sh\nexec '${chrome}' --ignore-certificate-errors --host-resolver-rules='${to}' "$@"\n`);
  chmodSync(file, 0o755);
}

if (import.meta.main) {
  const browser = createBrowser(process.argv[2] as string);
  await browser.install();
  console.log(browser.file);
  // The browser goes on by itself for a while.
  process.exit();
}
