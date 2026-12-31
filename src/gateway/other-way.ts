// Requests that do not use the line go out the way the machine normally does (D-77): through the company proxy if there
// is one, directly for those in NO_PROXY.
import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { tr } from '../lang/index.ts';
import { type Dial, httpConnect, socksConnect } from './line.ts';

/** Whether this host is in NO_PROXY: `*`, `corp.com`, `.corp.com`, `*.corp.com`, `host:port`. */
function skipped(list: string, host: string, port: number): boolean {
  return list
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
    .some((item) => {
      if (item === '*') return true;
      const [, name = '', p] = /^(.*?)(?::(\d+))?$/.exec(item) ?? [];
      const bare = name.replace(/^\*?\./, '');
      return (!p || Number(p) === port) && (host === bare || host.endsWith(`.${bare}`));
    });
}

const direct: Dial = async (host, port) => {
  const s = connect({ host, port });
  // If it closes before its user takes over, the service must not exit because of it.
  s.on('error', () => {});
  await once(s, 'connect');
  return s;
};

/** Connects to the company proxy itself. */
async function reach(proxy: URL): Promise<Socket> {
  const host = proxy.hostname.replace(/^\[|\]$/g, '');
  const secure = proxy.protocol === 'https:';
  const port = Number(proxy.port || (secure ? 443 : proxy.protocol.startsWith('socks') ? 1080 : 80));
  if (!secure) return direct(host, port);
  const s = tlsConnect({ host, port, servername: host });
  s.on('error', () => {});
  await once(s, 'secureConnect');
  return s;
}

export interface Way {
  dial: Dial;
  /** Plain requests given to an HTTP proxy carry the full address instead of using a tunnel. */
  whole?: { open: () => Promise<Socket>; headers: Record<string, string> };
}

export function otherWay(env: NodeJS.ProcessEnv, scheme: 'http' | 'https', host: string, port: number): Way {
  const get = (name: string) => env[name.toLowerCase()] || env[name.toUpperCase()];
  const text = get(`${scheme}_proxy`) || get('all_proxy');
  if (!text || skipped(get('no_proxy') ?? '', host.toLowerCase(), port)) return { dial: direct };
  const proxy = new URL(/^\w+:\/\//.test(text) ? text : `http://${text}`);
  const [user, password] = [proxy.username, proxy.password].map(decodeURIComponent);
  if (proxy.protocol.startsWith('socks')) {
    return {
      dial: async (h, p) => {
        const s = await reach(proxy);
        await socksConnect(s, h, p, user ? { user, password } : {});
        return s;
      },
    };
  }
  const auth = user ? `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` : undefined;
  return {
    dial: async (h, p) => {
      const s = await reach(proxy);
      const status = await httpConnect(s, h, p, auth);
      if (status === 200) return s;
      s.destroy();
      throw new Error(tr`Proxy ${proxy.host} cannot reach ${h} (returned ${status})`);
    },
    whole: { open: () => reach(proxy), headers: auth ? { 'proxy-authorization': auth } : {} },
  };
}
