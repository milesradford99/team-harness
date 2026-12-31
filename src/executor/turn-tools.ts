// Tools for one turn only (D-70): the session layer defines them and they run in the service; the agent only sees
// names, descriptions and what they return. Claude Code uses the SDK's in-process MCP; for Pi, the extension loaded
// with it registers them and calls go through its dialog protocol (pi-extension.ts); Antigravity connects to a local
// MCP server (antigravity-tools.ts).
import { createSdkMcpServer, type McpServerConfig, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { Told, ToolField, TurnTool } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

export const SERVER = 'team';
/** What these tools are called in Claude Code; progress recognizes them by this (progress.ts). */
export const claudeName = (name: string) => `mcp__${SERVER}__${name}`;

type Input = Record<string, unknown>;

/**
 * failed: it did not work. The agent has to see that this is a failure to change the parameters and try again;
 * otherwise it would take it for a result.
 */
export interface ToolResult {
  text: string;
  images?: Told['images'];
  failed?: true;
}
const failed = (text: string): ToolResult => ({ text, failed: true });

/**
 * Checks the parameters before running. Undeclared ones are dropped; for wrong ones, say what is wrong so that the
 * agent can correct them and try again.
 */
export async function callTool(tools: TurnTool[], name: string, input: Input): Promise<ToolResult> {
  const t = tools.find((x) => x.name === name);
  if (!t) return failed(tr`There is no tool ${name}.`);
  if (t.rich) return t.rich.call(input).catch((e: Error) => failed(tr`Failed: ${e.message}`));
  const clean: Record<string, string | number | undefined> = {};
  for (const [k, f] of Object.entries(t.input)) {
    const v = input[k];
    if (v === undefined || v === null || v === '') {
      if (!f.optional) return failed(tr`Parameter ${k} is missing: ${f.description}`);
      continue;
    }
    if (typeof v !== f.type || (f.options && !f.options.includes(String(v))))
      return failed(
        tr`Parameter ${k} is wrong; it should be ${f.options?.join(tr`, `) ?? (f.type === 'number' ? tr`a number` : tr`text`)}: ${f.description}`,
      );
    clean[k] = v as string | number;
  }
  try {
    return { text: await t.call(clean) };
  } catch (e) {
    return failed(tr`Failed: ${(e as Error).message}`);
  }
}

const zodOf = (f: ToolField) => {
  const base = f.options ? z.enum(f.options as [string, ...string[]]) : f.type === 'number' ? z.number() : z.string();
  const told = base.describe(f.description);
  return f.optional ? told.optional() : told;
};

const shapeOf = ({ input, rich }: TurnTool): z.ZodRawShape =>
  rich
    ? (z.fromJSONSchema(rich.schema as Parameters<typeof z.fromJSONSchema>[0]) as z.ZodObject).shape
    : Object.fromEntries(Object.entries(input).map(([k, f]) => [k, zodOf(f)]));

export function claudeTools(tools: TurnTool[] | undefined): Record<string, McpServerConfig> {
  if (!tools?.length) return {};
  const made = tools.map((t) =>
    tool(
      t.name,
      t.description,
      shapeOf(t),
      async (input) => {
        const r = await callTool(tools, t.name, input);
        const images = (r.images ?? []).map((i) => ({ type: 'image' as const, ...i }));
        return { content: [{ type: 'text', text: r.text }, ...images], isError: !!r.failed };
      },
      { annotations: { readOnlyHint: !!t.readOnly } },
    ),
  );
  return { [SERVER]: createSdkMcpServer({ name: SERVER, tools: made, alwaysLoad: true }) };
}

/**
 * For the extension of Pi: names, descriptions and JSON Schemas, in an environment variable. own are the driver's own
 * and do not go through callTool.
 */
export const piTools = (tools: TurnTool[] = [], own: object[] = []): Record<string, string> => {
  const all = [...tools.map(schemaOf), ...own];
  return all.length ? { TEAM_HARNESS_TOOLS: JSON.stringify(all) } : {};
};

const schemaOf = ({ name, description, input, rich }: TurnTool) => ({
  name,
  description,
  parameters: rich?.schema ?? {
    type: 'object',
    properties: Object.fromEntries(
      Object.entries(input).map(([k, f]) => [
        k,
        { type: f.type, description: f.description, ...(f.options ? { enum: f.options } : {}) },
      ]),
    ),
    required: Object.keys(input).filter((k) => !input[k]?.optional),
  },
});
