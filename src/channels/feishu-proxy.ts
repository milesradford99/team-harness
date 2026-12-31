// Sends the Feishu long connection through the proxy when the service can only go out through an HTTP proxy.
// The axios the SDK uses for API requests honors HTTPS_PROXY and NO_PROXY by itself; the ws used for the long
// connection does not and must be given an agent.
// Uses the proxy support built into Node, without a dependency. It needs Node 22.21 or 24.5 and later; earlier versions
// ignore the option and connect directly.
import { Agent, type AgentOptions } from 'node:https';

/**
 * Returns undefined when no proxy is configured, which connects directly as before. Only for https Open Platform
 * addresses (the mock in tests is http).
 */
export function longConnectionAgent(domain: string, env: NodeJS.ProcessEnv = process.env): Agent | undefined {
  if (!domain.startsWith('https:') || !(env.HTTPS_PROXY || env.https_proxy)) return undefined;
  // proxyEnv is newer than the @types/node in use, so the types do not have it yet.
  const options: AgentOptions & { proxyEnv: NodeJS.ProcessEnv } = { proxyEnv: env };
  return new Agent(options);
}
