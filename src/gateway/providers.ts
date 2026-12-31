// The model providers' own domains (D-77): in direct mode, which requests count as the agent's own traffic; in sandbox
// mode, which ones tasks may not reach directly.

/**
 * For Anthropic according to the official list
 * (https://code.claude.com/docs/en/network-config#network-access-requirements), including the analytics services it
 * uses;
 * the public sites on it, GitHub, npm and Google storage, do not count: tasks use them too, and heavily.
 */
const ANTHROPIC = [
  'anthropic.com',
  'claude.ai',
  'claude.com',
  'claudeusercontent.com',
  'http-intake.logs.us5.datadoghq.com',
  'browser-intake-us5-datadoghq.com',
];
const OPENAI = ['openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com'];
/**
 * Used by Antigravity (D-92): not officially listed; these are what 1.6.4 connects to when logging in and chatting,
 * plus a few model addresses written in the program. Includes its analytics service.
 */
export const GOOGLE = [
  'accounts.google.com',
  'antigravity.google',
  'oauth2.googleapis.com',
  'www.googleapis.com',
  'cloudcode-pa.googleapis.com',
  'daily-cloudcode-pa.googleapis.com',
  'aicode.googleapis.com',
  'businessaicode.googleapis.com',
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
  'play.googleapis.com',
];

/** The domains that use the line by default in direct mode; admins can change them. */
export const PROVIDER_DOMAINS = [...ANTHROPIC, ...OPENAI];

/**
 * These only send analytics, not model requests: seeing just these does not show that model requests use the line too.
 */
const STATS = [...ANTHROPIC.filter((d) => d.includes('datadoghq')), 'play.googleapis.com'];

/** host is one of the listed domains or a subdomain of one. */
export function within(domains: string[], host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}
export const isStats = (host: string) => within(STATS, host);

/** All domains of the provider this model address belongs to; just the address itself if unknown. */
export function sameProvider(url: string): string[] {
  const { hostname } = new URL(url);
  return [ANTHROPIC, OPENAI].find((group) => within(group, hostname)) ?? [hostname];
}

/**
 * The address for looking up the exit: its answer has the lines `ip=` and `loc=`. With Claude it asks Claude's own
 * domain, since with a VPN that routes by domain only that shows the same exit.
 */
export const traceUrl = (domains: string[]) =>
  within(domains, 'claude.ai') ? 'https://claude.ai/cdn-cgi/trace' : 'https://www.cloudflare.com/cdn-cgi/trace';
