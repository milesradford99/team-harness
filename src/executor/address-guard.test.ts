// Address checks on outgoing connections (INV-02, D-48, D-60): build the check from the sandbox configuration we give
// srt and run a table of addresses through it (srt's sandbox-manager calls the same createResolvedAddressGuard with
// this network configuration).
import assert from 'node:assert/strict';
import type { LookupAddress } from 'node:dns';
import { networkInterfaces } from 'node:os';
import { describe, it } from 'node:test';
import { createResolvedAddressGuard } from '@anthropic-ai/sandbox-runtime/dist/sandbox/resolved-address-guard.js';
import { mayConnect } from './ipc.ts';
import { sandboxSpec, sessionPaths } from './session-dir.ts';

const NAME = 'mirror.example.com';
const ALLOWED = [NAME, '10.1.2.3:8443'];

/** An allowlisted domain that resolves to one of these is never connected. */
const DENIED: [string, string][] = [
  ['127.0.0.1', '回环'],
  ['::1', 'IPv6 回环'],
  ['0.0.0.0', '未指定地址（多数系统上连到本机）'],
  ['169.254.169.254', '链路本地，AWS、GCP 的云元数据'],
  ['168.63.129.16', 'Azure 的平台地址（不在链路本地里）'],
  ['100.100.100.200', '阿里云的云元数据'],
  ['fd00:ec2::254', 'AWS 的 IPv6 云元数据'],
  ['::ffff:127.0.0.1', 'IPv4 映射写法的回环'],
  ['::ffff:169.254.169.254', 'IPv4 映射写法的云元数据'],
  ['64:ff9b::7f00:1', 'NAT64 写法的回环'],
  ['224.0.0.1', '组播'],
  ['10.0.0.5', '内网 10/8'],
  ['172.16.0.1', '内网 172.16/12'],
  ['192.168.1.1', '内网 192.168/16'],
  ['100.64.0.1', '运营商级 NAT'],
  ['fd12::1', 'IPv6 唯一本地地址'],
  ['64:ff9b::a00:5', 'NAT64 写法的内网'],
];

const network = sandboxSpec('/d', sessionPaths('/d', 's1'), ALLOWED, [], []).network;

describe('INV-02: address check at the sandbox exit', () => {
  const guard = createResolvedAddressGuard(network);

  it('INV-02: a domain that resolves to loopback, this machine, link-local, multicast, cloud metadata or an internal network is never connected, and neither is a public domain missing from the configuration', () => {
    for (const name of [NAME, 'blog.example.org']) {
      for (const [address, why] of DENIED) {
        assert.equal(guard.permits(name, address, 443), false, `${name} → ${address} (${why}) should be refused`);
      }
      assert.equal(guard.permits(name, '93.184.216.34', 443), true, 'a public address should connect');
    }
  });

  it("INV-02: an address on this machine's own network card is refused too (a service bound to 0.0.0.0 is as exposed as on loopback)", (t) => {
    const own = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && !i.internal && i.family === 'IPv4');
    if (!own) return t.skip('this machine has no IPv4 network card other than loopback');
    assert.equal(guard.permits(NAME, own.address, 443), false, `${own.address} is an address of this machine`);
  });

  it('INV-02: an internal host written as an IP literal in the access configuration still connects', () => {
    assert.equal(guard.permits('10.1.2.3', '10.1.2.3', 8443), true);
  });
});

it('INV-02: hosts missing from the configuration connect only on ports 80 and 443 of public domains', () => {
  for (const [host, port] of [
    ['blog.example.org', 443],
    ['xn--fiqs8s.example.com', 80],
  ] as const) {
    assert.ok(mayConnect(host, port), host);
  }
  for (const [host, port] of [
    ['10.0.0.5', 443],
    ['127.0.0.1', 80],
    ['0x7f.1', 80],
    ['2130706433', 80],
    ['::1', 80],
    ['[::1]', 443],
    ['localhost', 80],
    ['wiki', 443],
    ['blog.example.org', 8443],
    ['blog.example.org', undefined],
    ['example.org.', 443],
  ] as const) {
    assert.ok(!mayConnect(host, port), `${host}:${port}`);
  }
});

describe('INV-02: no second lookup between resolving and connecting', () => {
  it('INV-02: when bad addresses are mixed in, only the checked one is connected; when all are bad, it fails without connecting', async () => {
    const answers: Record<string, LookupAddress[]> = {
      [NAME]: [
        { address: '127.0.0.1', family: 4 },
        { address: '93.184.216.34', family: 4 },
      ],
      'rebind.example.com': [{ address: '169.254.169.254', family: 4 }],
    };
    const g = createResolvedAddressGuard({ ...network, resolve: (host, _opts, cb) => cb(null, answers[host] ?? []) });
    const lookup = (host: string) =>
      new Promise<string>((resolve, reject) =>
        g.lookupFor(443)(host, { all: false }, (err, address) => (err ? reject(err) : resolve(String(address)))),
      );
    assert.equal(await lookup(NAME), '93.184.216.34');
    await assert.rejects(lookup('rebind.example.com'), /blocked/);
  });
});
