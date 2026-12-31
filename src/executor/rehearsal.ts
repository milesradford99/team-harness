// How to start an agent in direct mode when capturing prompts (D-84): as usual, except that the model address is the
// service's own receiver and the login is a placeholder. The proxy for all other requests is the receiver too, and it
// forwards nothing, so no quota is used and nothing leaves this machine. In the sandbox only the given address can be
// reached anyway, so this is not needed there.
import { writeFile } from './safe-fs.ts';
import type { SessionPaths } from './session-dir.ts';
import { CLAUDE_NO_TELEMETRY, PLACEHOLDER } from './turn-env.ts';

/**
 * Claude Code: whether the machine uses another source of models (such as Bedrock) or a login, all of it has to be
 * overridden, or requests would go to the real service.
 */
export const rehearsedClaude = (url: string | undefined): Record<string, string> =>
  url
    ? {
        ANTHROPIC_BASE_URL: url,
        ANTHROPIC_API_KEY: PLACEHOLDER,
        ANTHROPIC_AUTH_TOKEN: '',
        CLAUDE_CODE_OAUTH_TOKEN: '',
        CLAUDE_CODE_USE_BEDROCK: '',
        CLAUDE_CODE_USE_VERTEX: '',
        CLAUDE_CODE_USE_FOUNDRY: '',
        ...CLAUDE_NO_TELEMETRY,
      }
    : {};

/** The model service for Pi, registered by the extension (pi-extension.ts). */
export const REHEARSED_PROVIDER = 'team-harness-prompts';

/**
 * Antigravity: gets another configuration directory that only says "use an API key"; without it, it will not send
 * requests to another address.
 */
export function rehearsedAntigravity(url: string, p: SessionPaths) {
  writeFile(p.config, 'antigravity-cli/settings.json', JSON.stringify({ modelProvider: 'gemini' }));
  return { home: p.config, env: { GEMINI_API_KEY: PLACEHOLDER, GOOGLE_GEMINI_BASE_URL: url } };
}
