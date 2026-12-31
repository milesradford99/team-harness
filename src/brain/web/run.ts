// team-harness, init and web all end up here: starts the web pages and opens them in the browser.

import { outside } from '../../computers/index.ts';
import { askingPassword, handOver, openBrowser, type Settings } from '../../config/index.ts';
import { CONSOLE_PORT, OPEN_MARK } from '../../host/index.ts';
import { tr } from '../../lang/index.ts';
import { currentCli } from '../service.ts';
import { openState } from '../state.ts';
import type { Moved } from './context.ts';
import { type Resume, startWeb, type WebServer } from './server.ts';

/**
 * When the version or the language changes, the old admin console hands its port and token to the new one through this environment
 * variable: only the same system user can read environment variables.
 */
const RESUME = 'TH_WEB_RESUME';

function resumed(): Resume | undefined {
  const text = process.env[RESUME];
  delete process.env[RESUME];
  return text ? (JSON.parse(text) as Resume) : undefined;
}

/** The program outside takes this line out of what is shown and opens the address in the browser there (D-122). */
function openOutside(web: WebServer): boolean {
  if (!process.env.TH_OPEN || !outside()) return false;
  console.log(`${OPEN_MARK}${web.ticket()}`);
  return true;
}

async function greet(web: WebServer, fixed: boolean) {
  const { port } = new URL(web.url);
  const opened = openOutside(web) || (await openBrowser(web.ticket(), process.env));
  if (!opened && process.env.SSH_CONNECTION && !outside()) {
    const user = process.env.USER ?? tr`<user>`;
    console.log(
      tr`You are logged in remotely. Complete two steps on your own computer:\n\n  1. Open a new terminal, run the following command and keep the window open (replace the end with the address of this machine):\n\n     ssh -N -L ${port}:127.0.0.1:${port} ${user}@<address of this machine>\n\n  2. Open this in the browser on your computer:\n\n     ${web.url}\n`,
    );
    if (!fixed)
      console.log(
        tr`The port changes with every start. If you often work remotely, team-harness web --port ${port} keeps it the same.`,
      );
  } else {
    console.log(opened ? tr`Opened in the browser. If it did not open by itself, visit:` : tr`Open this in a browser:`);
    console.log(`\n  ${web.url}\n`);
  }
  console.log(
    tr`This address can be used to change the configuration and access, so do not share it. Press Ctrl-C to close the page; a service that is already running is not affected.`,
  );
}

/**
 * Stays open until Ctrl-C is pressed. After a change of version, the admin console of the new version goes on using the
 * same address.
 */
export async function runWeb(dataDir: string, o: { port?: number; fresh?: Pick<Settings, 'agent'> }) {
  const resume = resumed();
  const state = openState(dataDir);
  let moved: Moved = () => {};
  let leave = () => {};
  const next = new Promise<Parameters<Moved> | undefined>((resolve) => {
    moved = (...to) => resolve(to);
    leave = () => resolve(undefined);
    process.once('SIGTERM', () => resolve(undefined));
    // While the system password is being asked for in this terminal, Ctrl-C means not entering it, not closing the
    // admin console.
    process.on('SIGINT', () => !askingPassword() && resolve(undefined));
  });
  // In a virtual machine only one port is forwarded to the computer outside, where the browser is (D-122).
  const port = resume?.port || o.port || (outside() ? CONSOLE_PORT : 0);
  const web = await startWeb(state, { ...o, port, ...(resume ? { resume } : {}), moved, leave }).catch((e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    throw new Error(
      tr`Port ${port} is in use, most likely by an admin console that is already open. Use that one, or close it with Ctrl-C in its terminal first.`,
    );
  });
  if (resume) console.log(resume.good || tr`The pages are now in English.`);
  else await greet(web, o.port !== undefined);
  void web.repair();
  const to = await next;
  await web.close();
  if (!to) return;
  const [good, env] = to;
  state.db.close();
  const handed: Resume = { port: Number(new URL(web.url).port), token: web.token, good };
  const command = env
    ? [...process.execArgv, ...process.argv.slice(1)]
    : [...currentCli(), 'web', '--data-dir', dataDir];
  process.exit(await handOver(command, { ...env, [RESUME]: JSON.stringify(handed) }));
}
