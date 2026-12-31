// Whether the port entered for members' computers or for the task page is free.
import { listenAt, outside } from '../../../computers/index.ts';
import { CONSOLE_PORT } from '../../../host/index.ts';
import { tr } from '../../../lang/index.ts';
import { settingsOf, type Web } from '../context.ts';

type Entry = 'computers' | 'taskPage';
type Listen = { listen: string; port: number };

/** Pairing computers uses the next port as well. */
const portsOf = (entry: Entry, { port }: Listen) => (entry === 'computers' ? [port, port + 1] : [port]);

export function portProblem(w: Web, entry: Entry, wanted: Listen): string | undefined {
  const ports = portsOf(entry, wanted);
  const other: Entry = entry === 'computers' ? 'taskPage' : 'computers';
  const used = settingsOf(w)?.[other];
  // In a virtual machine everything listens on 127.0.0.1, whichever address was chosen, and so does the admin console.
  const clash =
    (used &&
      listenAt(used.listen) === listenAt(wanted.listen) &&
      portsOf(other, used).some((p) => ports.includes(p))) ||
    (outside() && ports.includes(CONSOLE_PORT));
  return clash ? tr`Team Harness already uses this port for something else. Choose another one.` : undefined;
}
