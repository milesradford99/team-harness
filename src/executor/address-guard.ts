// Address checks for outbound traffic (INV-02, D-48): which hosts the sandbox may connect to, and which resolved
// addresses are refused. srt enforces it from this configuration.

/**
 * The sets built into srt (loopback, unspecified, link-local, multicast, broadcast, cloud metadata, addresses of this
 * machine's interfaces, including NAT64 and IPv4-mapped forms) do not include private networks, so they are added here:
 * a public domain should not lead the sandbox into the team's private network. An internal service has to be written as
 * `IP:port` in the access configuration; an administrator let it in on purpose, so this limit does not apply to it.
 */
const DENIED_RESOLVED_ADDRESSES: readonly string[] = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '100.64.0.0/10',
  'fc00::/7',
];

export function addressPolicy(allowedHosts: readonly string[]) {
  return { allowedDomains: [...allowedHosts], deniedResolvedAddresses: [...DENIED_RESOLVED_ADDRESSES] };
}
