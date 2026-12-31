// Swaps in the team's credentials for agents in direct mode (D-86): HTTPS to connected systems is decrypted here, the
// gateway is asked about every request, and it is encrypted again on the way out. In sandbox mode the srt of each turn
// does this. Direct mode has no sandbox but uses the same TLS code in srt. That code is not part of srt's public
// interface, so the version is pinned, and swapper.test.ts shows after an upgrade whether it still works.
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { getCACertificates } from 'node:tls';
import { createMitmCA, disposeMitmCA } from '@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-ca.js';
import {
  peekForClientHello,
  terminateAndForward,
} from '@anthropic-ai/sandbox-runtime/dist/sandbox/tls-terminate-proxy.js';
import type { EgressRequest, EgressVerdict } from '../contracts/index.ts';

type Ask = Pick<EgressRequest, 'method' | 'url' | 'headers'>;

export interface SwapperOptions {
  /** Certificates and secrets are kept here, readable only by this account. */
  dir: string;
  /**
   * Hosts whose requests need credentials swapped in: `host:port`, or 443 and 80 without a port. Looked up every time,
   * so connecting or disabling a system takes effect at once.
   */
  has: (host: string, port: number) => boolean;
  /** Asks the gateway. who: the turn. */
  judge: (who: string, q: Ask) => Promise<EgressVerdict>;
  /** Other certificate files this machine trusts, such as a company's own. Unreadable ones are skipped. */
  trusted?: string[];
}

export async function createSwapper({ dir, has, judge, trusted = [] }: SwapperOptions) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const [trust, tokenFile, system] = ['ca.pem', 'token', 'system.pem'].map((f) => join(dir, f)) as [
    string,
    string,
    string,
  ];
  // The trust bundle replaces the one a tool brings along, so company certificates installed in the system have to be
  // in it too.
  writeFileSync(system, getCACertificates('system').join('\n'));
  const ca = createMitmCA({ extraCaCertPaths: [system, ...trusted] });
  // The system cleans temporary directories from time to time, so copy it to our own directory; the private key stays
  // in memory only.
  copyFileSync(ca.trustBundlePath, trust);
  const upstreamCA = readFileSync(trust, 'utf8');
  await disposeMitmCA(ca);
  const secret = randomBytes(18).toString('base64url');
  writeFileSync(tokenFile, secret, { mode: 0o600 });
  return {
    /**
     * trust: the trust bundle, with the certificate issued here plus everything this machine trusted already. secret:
     * needed by requests with swapped-in credentials to go out.
     */
    ...{ has, judge, secret, trust },
    /**
     * Takes over a tunnel; requests with swapped-in credentials go out through back. If it does not contain HTTPS,
     * leaves it alone and returns what was read.
     */
    async tunnel(who: string, c: Socket, first: Buffer, { host, port }: { host: string; port: number }, back: URL) {
      const { isTLS, head } = await peekForClientHello(c, first);
      if (!isTLS) return head;
      const filter = async (r: Request) =>
        judge(who, { method: r.method, url: r.url, headers: Object.fromEntries(r.headers) });
      // Company certificates this machine trusts also have to be trusted when connecting out from here.
      const target = { hostname: host, port, upstreamCA, parentTunnel: { url: back, tokenFile } };
      terminateAndForward(ca, filter, undefined, undefined, c, head, target);
      return undefined;
    },
  };
}
