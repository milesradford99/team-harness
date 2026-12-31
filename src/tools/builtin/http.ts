// HTTP for the built-in programs: goes out through the sandbox proxy, which only reaches declared addresses.
// Node's own fetch is not used: it only honors proxy variables with NODE_USE_ENV_PROXY set.
import { EnvHttpProxyAgent, fetch, type RequestInit } from 'undici';

// Even declared addresses on this machine can only be reached through the proxy.
const dispatcher = new EnvHttpProxyAgent({ noProxy: '' });

export const viaProxy = (url: string | URL, init: RequestInit = {}) => fetch(url, { ...init, dispatcher });
