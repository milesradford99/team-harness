// Tools and instructions for working on a member's computer while the agent stays on the machine of the service (D-95).
// They are the same for every agent and go through the tools of the turn (turn-tools.ts).
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import type { ComputerPlace, Told, TurnTool } from '../contracts/index.ts';
import type { Hands } from './computer-hands.ts';
import { CAUTION, screenGuide } from './on-computer.ts';

/** Tools reported by the screen control component itself (MCP's tools/list). */
export interface ScreenTool {
  name: string;
  description?: string;
  inputSchema?: object;
}

type Asker = Pick<Hands, 'ask'>;

const PIECE = 2 * 1024 * 1024;
/**
 * How long one call waits for a command. MCP clients give up after 60 seconds by default, and not every agent can
 * change that, so stay below it; a command that is still running is looked at again later.
 */
const [WAIT, MAX_WAIT] = [30, 50];
const waitMs = (v: unknown) => Math.min(Math.max(Number(v ?? WAIT), 0), MAX_WAIT) * 1000;

interface Ran {
  n: number;
  code?: number | string;
  text: string;
  /** If the output is too long to give in full, where the full text is on the computer. */
  full?: string;
}

const told = ({ n, code, text, full }: Ran) =>
  [
    code === undefined
      ? `Still running, id ${n}. Use computer_output to follow it.`
      : `Finished with exit code ${code}.`,
    full ? `The output is too long, so only the end is shown. The full text is in ${full} on their computer.` : '',
    text ? `${code === undefined ? 'Output so far' : 'Output'}:\n${text}` : 'No new output.',
  ]
    .filter(Boolean)
    .join('\n');

/** A path on the machine of the service. The agent chooses its own working directory, so the full path is needed. */
function here(path: unknown): string {
  if (!isAbsolute(String(path))) throw new Error('Write the path on the server in full, starting with /');
  return String(path);
}

async function fetchFile(hands: Asker, from: string, to: string) {
  if ((await stat(to).catch(() => undefined))?.isDirectory())
    throw new Error(`${to} is a folder. Include the file name`);
  await mkdir(dirname(to), { recursive: true });
  const part = `${to}.th-part`;
  let size = 0;
  // Ask for the content only once the file is really open, and delete it only once it is closed: otherwise, after a
  // quick failure, the deletion comes first and the empty file is created after it.
  const file = await open(part, 'w');
  try {
    try {
      for (let end = false; !end; ) {
        const p = await hands.ask<{ data: string; end: boolean }>({ do: 'get', path: from, from: size });
        const bytes = Buffer.from(p.data, 'base64');
        size += bytes.length;
        await file.appendFile(bytes);
        end = p.end;
      }
    } finally {
      await file.close();
    }
    await rename(part, to);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
  return size;
}

async function sendFile(hands: Asker, from: string, to: string) {
  const { size } = await stat(from);
  let at = 0;
  for await (const b of createReadStream(from, { highWaterMark: PIECE })) {
    const data = (b as Buffer).toString('base64');
    await hands.ask({ do: 'put', path: to, data, from: at, end: at + b.length >= size });
    at += b.length;
  }
  if (!size) await hands.ask({ do: 'put', path: to, data: '', from: 0, end: true });
  return at;
}

const wait = {
  type: 'number',
  description: `How many seconds to wait, ${WAIT} by default and ${MAX_WAIT} at most. A command that has not finished by then keeps running`,
  optional: true,
} as const;

/** Descriptions and parameters are kept separately because the prompt document uses them too (scripts/prompts.ts). */
export const COMPUTER_ACTIONS = {
  computer_run: {
    description:
      "Runs a command on the requester's computer, with their login and environment. It uses their shell on macOS and Linux, and PowerShell on Windows. Each command runs by itself, so cd and variables do not carry over. A command that does not finish within the time limit keeps running, and its id is returned. Once you have given your answer, everything still running is stopped.",
    input: {
      command: { type: 'string', description: 'The command to run' },
      description: {
        type: 'string',
        description: "One sentence on what it does, shown to the requester, in the requester's language",
      },
      cwd: {
        type: 'string',
        description: 'The directory to run it in; ~ is their home directory. The default is the task directory',
        optional: true,
      },
      wait_seconds: wait,
    },
  },
  computer_output: {
    description:
      'Follows a command still running on their computer: returns the output since the last look and whether it has finished. It can also stop the command.',
    input: {
      id: { type: 'number', description: 'The id of the command' },
      wait_seconds: wait,
      stop: { type: 'string', description: 'Stops this command', options: ['yes'], optional: true },
    },
  },
  computer_copy: {
    description:
      'Copies a file between the server and their computer, replacing any file with the same name. Pack folders first. To look at images and PDFs or make larger changes to a file, fetch it to the server and use your own tools there.',
    input: {
      direction: {
        type: 'string',
        description: 'fetch copies from their computer to the server, send from the server to their computer',
        options: ['fetch', 'send'],
      },
      server_path: { type: 'string', description: 'The full path on the server, including the file name' },
      computer_path: {
        type: 'string',
        description: 'The path on their computer, including the file name; ~ is their home directory',
      },
    },
  },
} satisfies Record<string, Omit<TurnTool, 'name' | 'call'>>;

export function computerTools(hands: Asker): TurnTool[] {
  const call: Record<keyof typeof COMPUTER_ACTIONS, TurnTool['call']> = {
    computer_run: async ({ command, cwd, wait_seconds: w }) =>
      told(await hands.ask<Ran>({ do: 'run', command, cwd, wait: waitMs(w) })),
    computer_output: async ({ id, wait_seconds: w, stop }) =>
      told(await hands.ask<Ran>({ do: 'more', n: id, wait: waitMs(w), stop: !!stop })),
    computer_copy: async ({ direction, server_path: server, computer_path: path }) => {
      const move =
        direction === 'fetch' ? fetchFile(hands, `${path}`, here(server)) : sendFile(hands, here(server), `${path}`);
      return `Copied ${await move} bytes.`;
    },
  };
  return Object.entries(COMPUTER_ACTIONS).map(([name, t]) => ({
    name,
    ...t,
    call: call[name as keyof typeof COMPUTER_ACTIONS],
  }));
}

const SCREEN = 'screen_';

interface Shown {
  content?: { type: string; text?: string; data?: string; mimeType?: string }[];
  isError?: boolean;
}

function shown({ content = [], isError }: Shown): Told {
  const text = content.flatMap((c) => (c.type === 'text' && c.text ? [c.text] : [])).join('\n');
  if (isError) throw new Error(text || 'The screen operation did not succeed');
  const images = content.flatMap((c) =>
    c.type === 'image' && c.data ? [{ data: c.data, mimeType: c.mimeType ?? 'image/png' }] : [],
  );
  return { text: text || '(No text in the result)', images };
}

/**
 * The screen tools use the component's own descriptions and parameters, with a prefix added to the name. Recording
 * would save the member's screen to a file, and it is not needed.
 */
export const screenTools = (tools: ScreenTool[], hands: Asker): TurnTool[] =>
  tools
    .filter((t) => t.name !== 'recording')
    .map(({ name, description = '', inputSchema = { type: 'object' } }) => ({
      ...{ name: `${SCREEN}${name}`, description, input: {} },
      call: async () => '',
      rich: {
        schema: inputSchema,
        call: async (input) => shown(await hands.ask<Shown>({ do: 'screen', name, input })),
      },
    }));

/** Tells the agent where the member's computer is and how to use it. The same in every turn of a session. */
export const reachGuide = (p: Pick<ComputerPlace, 'name' | 'system' | 'home' | 'dir'>, screen: boolean) =>
  [
    `# The requester's computer
This task can operate the requester's own computer, "${p.name}" (${p.system}), with their login and without a sandbox. You run on the server, and your own tools and \`th\` only affect the server. To work on their computer, use the tools that start with \`computer_\` and \`${SCREEN}\`. Their home directory is ${p.home}. The task directory is ${p.dir}, for temporary files of this task only.
- When they say "my computer", "the desktop" or "local", they mean this computer, not the server.
- Keep secrets, credentials and other people's files from the server off their computer. Put the team's code there only when they ask for it.`,
    ...CAUTION,
    ...screenGuide(p.system, screen, SCREEN),
  ].join('\n');
