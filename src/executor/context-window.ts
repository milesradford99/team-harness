// The context window (D-106): when a conversation gets near this length, the agent compacts it itself. Without a
// setting the most is 400,000 tokens, and smaller windows are not enlarged. How each finds the original size: Claude
// Code takes the smaller of this and the model's; Pi compares them in the extension (pi-extension.ts); Pi in the
// sandbox and Antigravity are below 400,000 by default anyway.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MOST = 400_000;
/**
 * Claude Code treats a model it does not know as having a million, and there is no way to ask for the real size; most
 * such models have at least 200,000.
 */
const UNKNOWN = 200_000;
const CLAUDE = /claude|opus|sonnet|haiku|fable|default|best/i;

const CLAUDE_VAR = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
/** For Claude Code. */
export const claudeWindow = (model: string | undefined, context: number | undefined): Record<string, string> => ({
  [CLAUDE_VAR]: String(context ?? (!model || CLAUDE.test(model) ? MOST : UNKNOWN)),
});

/** Claude Code on this machine, or the directory it works in, has a window set already. */
function setAlready(config: string, cwd: string): boolean {
  const files = [
    join(config, 'settings.json'),
    ...['settings.json', 'settings.local.json'].map((f) => join(cwd, '.claude', f)),
  ];
  return files.some((f) => {
    try {
      const { autoCompactWindow, modelSettings, env } = JSON.parse(readFileSync(f, 'utf8'));
      const each = Object.values((modelSettings ?? {}) as Record<string, { autoCompactWindow?: unknown }>);
      const all = [autoCompactWindow, ...each.map((m) => m?.autoCompactWindow)];
      return all.some((n) => typeof n === 'number') || !!env?.[CLAUDE_VAR];
    } catch {
      return false;
    }
  });
}

interface OwnClaude {
  model?: string | undefined;
  context?: number | undefined;
  /** Directory of a separately signed-in account. */
  home?: string | undefined;
}
/**
 * Claude Code in direct mode. If the bot has no setting and the machine does, the machine's counts. config is its
 * configuration directory.
 */
export function ownClaudeWindow(own: OwnClaude, config: string, cwd: string): Record<string, string> {
  const set = (!own.home && process.env[CLAUDE_VAR]) || setAlready(config, cwd);
  return !own.context && set ? {} : claudeWindow(own.model, own.context);
}

/** For the extension of Pi in direct mode: reduces the model's window if it is larger than this. */
export const piWindow = (context = MOST): Record<string, string> => ({ TEAM_HARNESS_CONTEXT: String(context) });

/**
 * For Antigravity. Left alone without a setting; its default is about 260,000 (Google's service was simulated). The
 * variable is not in the official docs but works in 1.6.4. If the value is above the model's limit, it is ignored and
 * the default applies (docs/evidence.md).
 */
export const antigravityWindow = (context: number | undefined): Record<string, string> =>
  context ? { AGY_CLI_AUTO_COMPACT_OVERRIDE: String(context) } : {};
