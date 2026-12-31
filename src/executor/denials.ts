// Requests refused by the gateway are given to the model as extra context after the tool call: clients like git and
// curl only show HTTP 403, and the real reason is here.
import type { HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';

/** A record of a refusal: the method, the address without its query, and the gateway's reason. */
export function denialLine(method: string, url: string, reason: string): string {
  let target = url;
  try {
    const u = new URL(url);
    target = `${u.origin}${u.pathname}`;
  } catch {}
  return `${method} ${target}: ${reason}`;
}

/** Puts the collected reasons into a text for the model and clears them; undefined if there are none. */
export function takeDenials(denials: string[]): string | undefined {
  if (!denials.length) return undefined;
  const lines = [...new Set(denials.splice(0))];
  const shown = lines.slice(0, 10).map((l) => `- ${l.slice(0, 500)}`);
  if (lines.length > 10) shown.push(`- … and ${lines.length - 10} more`);
  return [
    'The Team Harness gateway refused these requests from the last tool call (git, curl and others only show HTTP 403; the actual reasons are here):',
    ...shown,
    'Do not try to get around this by writing the request differently. Tell the requester the reason, so that someone with access can handle it if needed.',
  ].join('\n');
}

/** How Claude Code's hook carries this text. */
export function reportDenials(
  denials: string[],
  event: 'PostToolUse' | 'PostToolUseFailure' | 'PostToolBatch',
): HookJSONOutput {
  const additionalContext = takeDenials(denials);
  return additionalContext ? { hookSpecificOutput: { hookEventName: event, additionalContext } } : {};
}
