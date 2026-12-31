// Tests run cut off from the internet (scripts/offline.ts), but systemd starts background jobs in the outer network, so
// neither side can reach the other's ports.
// This makes a background job enter the test's network before running; it runs as is when nothing is cut off.
import { readlinkSync } from 'node:fs';

export function inThisNet(command: string): string {
  const net = readlinkSync('/proc/self/ns/net');
  return `[ "$(readlink /proc/self/ns/net)" = '${net}' ] || enter='nsenter --target ${process.pid} --user --net --preserve-credentials'
exec $enter ${command}`;
}
