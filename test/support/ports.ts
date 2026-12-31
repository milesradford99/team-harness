// Ports that tests must fix in advance. Test files run at the same time, so each process picks from its own range and
// skips ports in use; all are below 32768: above that the system hands them out for `listen(0)`, and one that looked
// free may belong to another file a moment later.
import { existsSync, readFileSync } from 'node:fs';

const [FROM, BLOCKS, SIZE] = [10_000, 1100, 20];
let used = 0;

/** Ports in use on this machine; machines without IPv6 have no tcp6. */
function busy(): Set<number> {
  const lines = ['tcp', 'tcp6']
    .filter((f) => existsSync(`/proc/net/${f}`))
    .flatMap((f) => readFileSync(`/proc/net/${f}`, 'utf8').split('\n').slice(1));
  return new Set(lines.map((l) => Number.parseInt(l.trim().split(/\s+/)[1]?.split(':')[1] ?? '', 16)));
}

/**
 * A port of this process's own, with the next one reserved too: the entry for connecting computers needs it for
 * pairing.
 */
export function testPort(): number {
  const taken = busy();
  for (;;) {
    const port = FROM + (((process.pid % BLOCKS) * SIZE + used++ * 2) % (BLOCKS * SIZE));
    // fetch and browsers refuse to connect to 10080 (https://fetch.spec.whatwg.org/#port-blocking).
    if (port !== 10080 && !taken.has(port) && !taken.has(port + 1)) return port;
  }
}
