// When the front uses Antigravity, agy runs this before every tool call (INV-15). It is a separate script: the call
// comes in on standard input, and a line on standard output blocks it. The custom agent's tools setting keeps out tools
// that run commands and write files, but it cannot turn off MCP servers configured on the machine, which stay reachable
// when the machine's settings are used. So only reading files and the team's own tools are allowed here, and everything
// else is blocked, including anything added later.
import { text } from 'node:stream/consumers';

/**
 * Same as SERVER in turn-tools.ts. It is not imported from there: that would load the whole SDK and slow down every
 * call.
 */
const TEAM = 'team';
const PLAIN = ['read_file', 'manage_task'];
const VIA_MCP = ['call_mcp_tool', 'list_resources', 'read_resource'];

const { toolCall } = JSON.parse(await text(process.stdin)) as {
  toolCall: { name: string; args?: { ServerName?: unknown } };
};
const { name, args } = toolCall;
const ok = PLAIN.includes(name) || (VIA_MCP.includes(name) && args?.ServerName === TEAM);
if (!ok) {
  const reason =
    '(Team Harness) The front desk cannot use this tool. It can only read files, search, and manage tasks. For hands-on work, start a task.';
  process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
}
