// line in config.json: which network line the agent's model requests use (D-77). Present means enabled; the ISP
// password is in secrets.json.

import { tr } from '../lang/index.ts';
import { httpUrl, section } from './shape.ts';

export interface LineSettings {
  /** The local HTTP proxy of the VPN software, such as http://127.0.0.1:7890. */
  proxy: string;
  /** Then goes through the SOCKS5 exit of an ISP. */
  isp?: { host: string; port: number; user?: string };
  /** The exit confirmed when enabling; if it changes, model requests are stopped. */
  exit: { ip: string; region: string };
  /**
   * The address for looking up the exit, whose answer must have the lines `ip=` and `loc=`; the built-in one if not
   * given.
   */
  check?: string;
  /** Which domains use the line in direct mode; the built-in ones if not given. */
  domains?: string[];
}

const HOST = /^(?=.{1,253}$)[\w-]+(\.[\w-]+)*$|^[\da-f:]+$/i;
const DOMAIN = /^(?=.{1,253}$)[a-z\d-]+(\.[a-z\d-]+)+$/;

function ispSettings(v: unknown): NonNullable<LineSettings['isp']> {
  const { host, port, user } = section(v, 'line.isp', ['host', 'port', 'user']);
  if (typeof host !== 'string' || !HOST.test(host))
    throw new Error(tr`line.isp.host must be a host name or IP without a port.`);
  if (!Number.isInteger(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error(tr`line.isp.port must be a port from 1 to 65535.`);
  }
  if (user !== undefined && (typeof user !== 'string' || !user))
    throw new Error(tr`line.isp.user must be an account name.`);
  return { host, port: Number(port), ...(user === undefined ? {} : { user }) };
}

export function lineSettings(value: unknown): LineSettings {
  const { proxy, isp, exit, check, domains } = section(value, 'line', ['proxy', 'isp', 'exit', 'check', 'domains']);
  if (!httpUrl(proxy, 'line.proxy').startsWith('http:')) {
    throw new Error(tr`line.proxy must be the address of an HTTP proxy, for example http://127.0.0.1:7890.`);
  }
  const { ip, region } = section(exit, 'line.exit', ['ip', 'region']);
  if (typeof ip !== 'string' || !ip || typeof region !== 'string' || !region) {
    throw new Error(
      tr`line.exit must have the confirmed ip and region; test and enable the line in the admin console.`,
    );
  }
  const good =
    Array.isArray(domains) && domains.length > 0 && domains.every((d) => typeof d === 'string' && DOMAIN.test(d));
  if (domains !== undefined && !good)
    throw new Error(tr`line.domains must be a list of domains in lowercase, without * and ports.`);
  return {
    proxy: proxy as string,
    ...(isp === undefined ? {} : { isp: ispSettings(isp) }),
    exit: { ip, region },
    ...(check === undefined ? {} : { check: httpUrl(check, 'line.check') }),
    ...(domains === undefined ? {} : { domains: domains as string[] }),
  };
}
