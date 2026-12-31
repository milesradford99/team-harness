// The addresses of this computer (D-122).
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

/**
 * Internal addresses, the same as in src/computers/address.ts, which a program without the service cannot import;
 * src/brain/outside.test.ts compares the two.
 */
const INSIDE = new BlockList();
for (const [net, bits] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
] as const)
  INSIDE.addSubnet(net, bits, 'ipv4');
INSIDE.addSubnet('fc00::', 7, 'ipv6');
INSIDE.addAddress('::1', 'ipv6');

export const isInternal = (address: string): boolean => {
  const v = isIP(address);
  return v !== 0 && INSIDE.check(address, v === 4 ? 'ipv4' : 'ipv6');
};

export interface Network {
  /** Colleagues can reach these; ports are only ever opened on them. */
  inside: string[];
  /** All addresses, also public ones: the service must not reach any program of this computer through them. */
  all: string[];
}

export function network(): Network {
  const all = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => !a.internal && !/^fe80:/i.test(a.address))
    .map((a) => a.address);
  return { inside: all.filter(isInternal), all: [...new Set(all)].sort() };
}
