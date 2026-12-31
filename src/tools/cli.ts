// Official command lines as tools (D-79): the agent types `aliyun ecs DescribeInstances …` as usual, and the command
// runs on the service's side, where the credential is.
// Whether it reads or writes depends only on the leading words, compared with the rules in the manifest; anything
// unrecognized counts as writing, and parameters that change identity or address are always refused.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { z } from 'zod';
import type { Program } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Action } from './manifest.ts';

/** A command of the same name is put into the sandbox and must not hide the basic ones. */
export const TAKEN = /^(?:th|sudo|git|gh|node|npm|python3?|(?:ba|z|da)?sh|curl|env|cat|rm|mktemp|printf)$/;
const PLATFORMS = ['linux-x64', 'linux-arm64'] as const;
const HERE = `linux-${process.arch}` as (typeof PLATFORMS)[number];
const MAX_WORDS = 100 * 1024;

const pattern = z
  .string()
  .regex(
    /^[^\s-]\S*(?: [^\s-]\S*)*$/,
    tr`must be words separated by single spaces; * stands for anything within a word`,
  );

export const cliSchema = z.strictObject({
  /** The command the agent types, and also the program that really runs. */
  command: z
    .string()
    .regex(/^[a-z][a-z0-9_.-]{0,30}$/)
    .refine((c) => !TAKEN.test(c), tr`cannot be the name of a basic system command`),
  /** Where to download it, by `system-architecture`; if not given, uses the one on the machine running the service. */
  download: z
    .partialRecord(
      z.enum(PLATFORMS),
      z
        .array(
          z.strictObject({
            url: z.url(),
            sha256: z.string().regex(/^[0-9a-f]{64}$/, tr`must be 64 lowercase hexadecimal digits`),
            /** The directory of the program inside the archive. */
            bin: z
              .string()
              .regex(/^[\w.-]+(?:\/[\w.-]+)*$/)
              .refine((p) => !p.split('/').includes('..'), tr`cannot contain ..`)
              .optional(),
          }),
        )
        .min(1),
    )
    .optional(),
  /** Which commands read: compared word by word from the first; `* get*` means the second word starts with get. */
  read: z.array(pattern).min(1),
  /**
   * Sounds like reading but really returns secrets or the like, so it counts as writing; takes precedence over read.
   */
  write: z.array(pattern).default([]),
  /** Parameters that are always refused, such as `--profile`. */
  refuse: z.array(z.string().regex(/^--?[A-Za-z][\w-]*$/)).default([]),
  /**
   * Only what read and write list is open: everything else is not run and cannot be requested. If not given, the rest
   * counts as writing with approval.
   */
  closed: z.boolean().optional(),
});
export type Cli = z.infer<typeof cliSchema>;

/** The name used in the action when the resource is the first word; no parameter can have it. */
const FIRST_WORD = tr`the first word of the command`;

/** Permissions have two actions, reading and writing; if resources is declared, the first word is the resource. */
export function cliActions(
  resources: string[],
  { closed, write }: Pick<Cli, 'closed' | 'write'>,
): Record<string, Action> {
  const resource = resources.length ? { resource: `{${FIRST_WORD}}` } : {};
  const read: Action = { description: tr`Commands that only read`, access: 'read', input: {}, ...resource };
  if (closed && !write.length) return { read };
  return {
    read,
    write: {
      description: closed ? tr`Commands that change something` : tr`All other commands`,
      access: 'write',
      input: {},
      ...resource,
    },
  };
}

export const programsOf = (cli: Cli): Program[] | undefined => {
  // Not offered for this platform: the same as without a download address, the one installed on the machine is used.
  return cli.download?.[HERE]?.map(({ bin, ...p }) => ({ ...p, ...(bin ? { bin } : {}) }));
};

const matches = (pattern: string, words: string[]) => {
  const want = pattern.split(' ');
  return (
    words.length >= want.length &&
    want.every((w, i) => {
      const parts = w.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      return new RegExp(`^${parts.join('[\\s\\S]*')}$`).test(words[i] as string);
    })
  );
};

/**
 * Single-letter parameters can be combined (`-qp`), so one counts if it is anywhere in the letters.
 * Long ones can be cut short: command lines written in Python accept `--endp` (seen with aws and tccli), so a prefix
 * counts too.
 */
const refused = (cli: Cli, word: string) =>
  cli.refuse.find((r) => {
    const name = word.split('=')[0] as string;
    return r.length === 2
      ? /^-[A-Za-z]/.test(name) && name.includes(r[1] as string)
      : /^--./.test(name) && r.startsWith(name);
  });

const quoted = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`);

export interface CliCall {
  access: 'read' | 'write';
  /** The leading words, such as `ecs DeleteInstance`. */
  name: string;
  /** The resource name; missing if resources is not declared. */
  resource?: string;
  /** The complete command, ready to copy and run. */
  line: string;
}

/**
 * Parameters can only refer to files passed along (files). The tool process has the credential in its own environment
 * variables,
 * which `/proc/self/environ` would reveal, and aws and tccli even replace `file://` with the content of the file.
 */
function checkPaths(words: string[], files: string[]) {
  const sent = (p: string) => files.includes(posix.normalize(p));
  for (const w of words) {
    for (const [, p = ''] of w.matchAll(/(?:^|=)fileb?:\/\/([^,\]}]*)/gi))
      if (!sent(p))
        throw new Error(
          tr`file:// can only refer to files in the workspace; use a relative path, and not a hidden file`,
        );
    for (const p of [w, w.slice(w.indexOf('=') + 1)])
      if (!sent(p) && /^\/(?:proc|dev)(?:\/|$)/.test(posix.resolve('/', p)))
        throw new Error(tr`Files in /proc and /dev cannot be used`);
  }
}

/**
 * Looks at a command: whether it reads or writes, and which resource it touches. Throws an explanation if it cannot be
 * run.
 */
export function readCommand(cli: Cli, resources: string[], words: string[], files: string[] = []): CliCall {
  const flag = words.findIndex((w) => w.startsWith('-'));
  const lead = flag < 0 ? words : words.slice(0, flag);
  const first = lead[0];
  if (!first)
    throw new Error(
      tr`Parameters go after the command, for example ${cli.command} ${resources[0] ?? tr`<command>`} … --parameter value`,
    );
  if (resources.length && !resources.includes(first))
    throw new Error(tr`${cli.command} ${first} is not open; available: ${resources.join(tr`, `)}`);
  const bad = words.map((w) => refused(cli, w)).find((r) => r !== undefined);
  if (bad) throw new Error(tr`The parameter ${bad} is not allowed`);
  checkPaths(words, files);
  const size = words.reduce((n, w) => n + Buffer.byteLength(w), 0);
  if (size > MAX_WORDS)
    throw new Error(tr`The command is ${size} bytes and the limit is ${MAX_WORDS} bytes; split it into several runs`);
  // Looking up usage: nothing but the command's own words and a final --help.
  const help = lead.length === words.length - 1 && words.at(-1) === '--help';
  const write = cli.write.some((p) => matches(p, lead));
  const read = help || (!write && cli.read.some((p) => matches(p, lead)));
  if (!read && !write && cli.closed) {
    const open = [...cli.read, ...cli.write].filter((p) => matches(p.split(' ')[0] as string, [first]));
    throw new Error(tr`${[cli.command, ...lead.slice(0, 2)].join(' ')} is not open; available: ${open.join(tr`, `)}`);
  }
  return {
    access: read ? 'read' : 'write',
    name: lead.join(' ').slice(0, 100),
    ...(resources.length ? { resource: first } : {}),
    line: [cli.command, ...words].map(quoted).join(' '),
  };
}

export const digestOfCommand = (parts: string[], words: string[]) =>
  createHash('sha256')
    .update(JSON.stringify([...parts, words]))
    .digest('hex')
    .slice(0, 32);

/** The lines of the manifest about the command line, for admins. */
export function describeCli(cli: Cli): string[] {
  const here = cli.download?.[HERE];
  const from = here
    ? tr`${here.map((a) => a.url).join(tr`, `)} (checksum fixed)`
    : tr`Not downloaded; uses the command on the machine running the service`;
  return [
    tr`Command: ${cli.command}`,
    tr`Download address: ${from}`,
    tr`Reads: ${cli.read.join(tr`, `)}`,
    ...(cli.write.length
      ? [
          tr`${cli.closed ? tr`Writes, approved each time without permission` : tr`Except, counted as writing`}: ${cli.write.join(tr`, `)}`,
        ]
      : []),
    cli.closed
      ? tr`All other commands: not open`
      : tr`Writes: all other commands, approved each time without permission`,
    ...(cli.refuse.length ? [tr`Forbidden parameters: ${cli.refuse.join(tr`, `)}`] : []),
  ];
}
