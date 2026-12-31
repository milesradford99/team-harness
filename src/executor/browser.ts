// The browser for website logins (D-93): installing and removing it, and asking the keeper process for tabs. Used by
// both the service and the admin console.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { tr } from '../lang/index.ts';
import { chromeProgram } from './browser-chrome.ts';
import { keeperIn } from './browser-start.ts';
import type { TabRequest, Tabs } from './browser-tabs.ts';
import { binOf, createPrograms } from './tool-programs.ts';

const NOT_HERE = tr`Website logins currently only work when the service runs on Linux`;

export type ScreenStep = Parameters<Tabs['input']>[1][number];

export interface Browser {
  /** Whether this machine can use it. */
  supported: boolean;
  /** Where the Chrome program is. */
  file: string;
  /** Whether an administrator has installed it. */
  installed(): boolean;
  /** Downloads it and tries to start it once; nothing is downloaded if it is there already. */
  install(): Promise<void>;
  /** Deletes the program and the logins of all websites. */
  remove(): Promise<void>;
  /** Opens a tab; returns the keeper's port and the tab's ID. Throws if it has never been installed. */
  open(o: TabRequest): Promise<{ port: number; id: string }>;
  close(id: string): Promise<void>;
  /**
   * The login picture right now, as a base64 JPEG. moved: the page has changed since it was opened, said only once per
   * opening.
   */
  shot(id: string): Promise<{ jpeg: string; moved: boolean }>;
  input(id: string, steps: ScreenStep[]): Promise<void>;
  /** Signs out of these websites. */
  forget(hosts: string[]): Promise<void>;
}

export function createBrowser(dataDir: string, proxy = () => ''): Browser {
  const home = join(dataDir, 'browser');
  const mark = join(home, 'installed');
  const program = chromeProgram();
  const file = program ? join(binOf(dataDir, program), 'chrome') : '';
  const download = createPrograms(dataDir);
  const installed = () => existsSync(mark);

  const { now, ask, alive, reach } = keeperIn(home, file, proxy);

  const prepare = async () => {
    if (!program) throw new Error(NOT_HERE);
    await download([program]);
  };
  const running = async () => {
    const at = await alive();
    if (!at) throw new Error(tr`The sign-in screen has been closed`);
    return at;
  };

  return {
    supported: !!program,
    file,
    installed,
    async install() {
      await prepare();
      await reach();
      writeFileSync(mark, '');
    },
    async remove() {
      const at = await alive();
      if (at) await ask(at, 'stop').catch(() => {});
      for (const until = Date.now() + 10_000; now() && Date.now() < until; ) await sleep(100);
      rmSync(home, { recursive: true, force: true });
      if (program) rmSync(join(dataDir, 'programs', program.sha256), { recursive: true, force: true });
    },
    async open(o) {
      if (!program) throw new Error(NOT_HERE);
      if (!installed())
        throw new Error(
          tr`The browser has not been installed yet. Ask an admin to open this tool under "External tools" in the admin console and install it`,
        );
      // After an update of the service Chrome may have a new version; download it when it is needed.
      await prepare();
      const once = async () => {
        const at = await reach();
        return { port: at.port, id: (await ask(at, 'open', o)).id as string };
      };
      // It happened to be exiting because nobody used it; start it again.
      return once().catch((e: Error & { said?: boolean }) => {
        if (e.said) throw e;
        return once();
      });
    },
    async close(id) {
      const at = await alive();
      if (at) await ask(at, 'close', { id });
    },
    shot: async (id) => (await ask(await running(), 'shot', { id })) as unknown as { jpeg: string; moved: boolean },
    input: async (id, steps) => void (await ask(await running(), 'input', { id, steps })),
    async forget(hosts) {
      await prepare();
      await ask(await reach(), 'forget', { hosts });
    },
  };
}
