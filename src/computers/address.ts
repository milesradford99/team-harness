// Which addresses the entry may listen on (INV-18): only internal ones. Public addresses and 0.0.0.0 are not allowed,
// not even through the configuration file.
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { outside } from './outside.ts';

const INSIDE = new BlockList();
for (const [net, bits] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  // The range of carrier-grade NAT, which cannot be routed from the internet; some companies and VPN software use it.
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
] as const)
  INSIDE.addSubnet(net, bits, 'ipv4');
INSIDE.addSubnet('fc00::', 7, 'ipv6');
INSIDE.addAddress('::1', 'ipv6');

export const isInside = (address: string): boolean => {
  const v = isIP(address);
  return v !== 0 && INSIDE.check(address, v === 4 ? 'ipv4' : 'ipv6');
};

/**
 * The internal addresses colleagues can reach the service at, to choose from. In a virtual machine they are those of the
 * computer outside; its own ones look internal too, but nobody else can reach them.
 */
export const insideAddresses = (): string[] => outside()?.addresses.filter(isInside) ?? ownAddresses();

/** Where to listen so that colleagues reach the service at host. */
export const listenAt = (host: string): string => (outside() ? '127.0.0.1' : host);

/** The internal addresses of this machine itself, without the loopback ones. */
export const ownAddresses = (): string[] =>
  Object.values(networkInterfaces()).flatMap((all) =>
    (all ?? []).filter((a) => !a.internal && isInside(a.address)).map((a) => a.address),
  );
