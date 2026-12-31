// When the service runs in the virtual machine of a Mac or Windows computer (D-122), colleagues reach it through that
// computer. The program outside writes the computer's addresses into this file, which the service can only read, and
// forwards from there to 127.0.0.1 here. Without the file, the service runs directly on a Linux machine.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Only tests set the variable. */
const file = () => process.env.TH_OUTSIDE ?? '/etc/team-harness/outside.json';

export interface Outside {
  /** The addresses of the computer in its network; there may be none at the moment. */
  addresses: string[];
  /** Where the 127.0.0.1 of the computer is reached from here. */
  loopback: string;
}

/** Read every time, because the computer may change networks. A broken file is an error, not a missing one. */
export function outside(): Outside | undefined {
  let text: string;
  try {
    text = readFileSync(file(), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  return JSON.parse(text) as Outside;
}

/** The proxy that leads out through the program outside (vm.yaml writes it), for the service file. */
export function proxyFile(): string | undefined {
  const at = join(dirname(file()), 'proxy.env');
  return existsSync(at) ? at : undefined;
}
