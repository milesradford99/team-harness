// Takes a request to the model apart (D-84): who wrote each piece, what it is called, how large it is and its original
// text. Each agent puts things in different places; all those differences are handled here.

import { tr } from '../../lang/index.ts';
import type { Ask } from './receiver.ts';

/** Who wrote it: the agent itself, the service, the team, or whoever gave the command in this turn. */
export type Owner = 'agent' | 'Team Harness' | 'team' | 'turn';

export interface Segment {
  name: string;
  text: string;
  /** Roughly how many tokens, counted as really sent: text has extra line breaks to be easier to read. */
  size: number;
}

export interface Group {
  name: string;
  owner: Owner;
  list: Segment[];
}

const CJK = /[\u3000-\u9fff\uff00-\uffef“”‘’…—]/g;
/**
 * An estimate without calling any API: 1.2 per Chinese character and 0.39 per other character, checked against the
 * measured usage of real requests (docs/evidence.md).
 */
export function sizeOf(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return Math.round((text.length - cjk) * 0.39 + cjk * 1.2);
}
export const total = (list: { size: number }[]) => list.reduce((n, s) => n + s.size, 0);

const segment = (name: string, text: string): Segment => ({ name, text, size: sizeOf(text) });
const textsOf = (c: string | { text?: string }[] = '') => (typeof c === 'string' ? [c] : c.map((b) => b.text ?? ''));

/** Built-in sections have English headings and get an understandable name; those not listed keep their own heading. */
const NAMES: [RegExp, string][] = [
  [/^# Harness/, tr`Conventions of the runtime environment`],
  [/^# (auto )?memory/i, tr`How to write memories`],
  [/^# Environment/, tr`Environment and model`],
  [/^# Context management/, tr`Context compaction and ways of working`],
  [/^# Session-specific/, tr`How to call skills`],
  [/^<tools>/, tr`Tool list`],
  [/^<(rules|guidelines)>/, tr`Working guidelines`],
  [/^<docs>/, tr`Where its own documentation is`],
  [/^<(model|cwd|user_information)>/, tr`Model and directories`],
  [/^<artifacts>/, tr`How to write artifacts`],
  [/^<subagents>/, tr`Subagents`],
  [/^<messaging>/, tr`Messaging`],
  [/^<slash_commands>/, tr`Slash commands`],
  [/^<work_efficiently>/, tr`Working efficiently`],
  [/^<communication_style>/, tr`Communication style`],
  [/^<conversation_transcript>/, tr`Where conversations are recorded`],
  [/^<mcp_servers>/, tr`MCP servers`],
  [/^<cli_overrides>/, tr`Command line environment`],
  [/^<identity>/, tr`Identity`],
];
const nameOf = (head: string) =>
  NAMES.find(([re]) => re.test(head))?.[1] ??
  /^(?:#+ (.+)|<(\w+)>)/.exec(head)?.slice(1).find(Boolean) ??
  tr`Introduction`;

/** Splits at the top-level headings; with tags the outermost tags count as well. Code blocks do not count. */
function cut(text: string, tags: boolean): Segment[] {
  const out: string[][] = [[]];
  let fenced = false;
  let inside = '';
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const open = (tags && !inside && /^<([a-z_]+)>$/.exec(line)?.[1]) || '';
    if (open || (!fenced && !inside && line.startsWith('# '))) out.push([]);
    inside ||= open;
    out.at(-1)?.push(line);
    if (inside && line === `</${inside}>`) {
      inside = '';
      out.push([]);
    }
  }
  const whole = out.map((lines) => lines.join('\n').trim()).filter(Boolean);
  return whole.map((t) => segment(nameOf(t.split('\n')[0] ?? ''), t));
}

/** Where our text begins: for tasks it follows the built-in part; for the front all of it is ours. */
const STARTS = ['# Answering in the group\n', "You are the bot's front desk in"];
/** Where it ends: the sections the agent adds after it. */
const ENDS = /\n(?:<\/addendum>|<(?:project_context|skills|model|cwd|user_information|mcp_servers|addendum)>)/;

/** Start and end of our part of the system prompt; an empty one if there is none. */
export function oursIn(text: string): [from: number, to: number] {
  const found = STARTS.map((s) => text.indexOf(s)).filter((i) => i >= 0);
  if (!found.length) return [text.length, text.length];
  const from = Math.min(...found);
  const end = ENDS.exec(text.slice(from));
  return [from, end ? from + end.index : text.length];
}

const OUR_SKILL = /^(team-harness-[\w-]+|write-repo-agents-md)$/;

/** The list of skills: Pi uses tags, the other two one per line. */
function skillsIn(text: string): Segment[] {
  const tagged = [...text.matchAll(/<skill>\s*<name>([^<]+)<\/name>[\s\S]*?<\/skill>/g)];
  if (tagged.length) return tagged.map(([t, name = '']) => segment(name, t));
  return text.split(/\n(?=- [a-z][\w-]+)/).flatMap((t) => {
    const name = /^- ([\w-]+(?::[\w-]+)*)/.exec(t)?.[1];
    return name ? [segment(name, t.trim())] : [];
  });
}

class Splitter {
  readonly native: Segment[] = [];
  readonly ours: Segment[] = [];
  readonly team: Segment[] = [];
  readonly turn: Segment[] = [];
  readonly skills: Segment[] = [];

  system(text: string) {
    let rest = text;
    const take = (re: RegExp): string => {
      const found = re.exec(rest)?.[0] ?? '';
      if (found) rest = rest.replace(found, () => '\n');
      return found.trim();
    };
    for (const tag of ['project_context', 'user_rules']) {
      const rules = take(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`));
      if (rules) this.#rules(rules);
    }
    this.skills.push(...skillsIn(take(/<skills>[\s\S]*?<\/skills>/)));
    const [from, to] = oursIn(rest);
    this.ours.push(...cut(rest.slice(from, to), false));
    this.native.push(...cut(`${rest.slice(0, from)}\n${rest.slice(to)}`.replace(/<\/?addendum>/g, ''), true));
  }

  #rules(text: string) {
    this.team.push(segment(tr`Team rules AGENTS.md`, text));
  }

  /** Claude Code puts the rules, skills and environment at the beginning of the conversation. */
  message(role: string, text: string) {
    const body = text.replace(/^<system-reminder>\n|\n?<\/system-reminder>\s*$/g, '');
    if (role === 'system') this.#reminder(body);
    else if (body.startsWith('Codebase and user instructions')) this.#rules(body);
    else if (body.startsWith('Auto-memory')) this.team.push(segment(tr`Index of notes`, body));
    else if (body.startsWith('Attribution')) this.native.push(segment(tr`Commit attribution`, body));
    // Contains paths of the session itself, so it is not in the system prompt (D-121).
    else if (body.startsWith('# Memory')) this.native.push(segment(tr`How to write memories`, body));
    else if (body.trim()) this.turn.push(segment(tr`The command and its context`, body));
  }

  #reminder(body: string) {
    const [agents, skills] = ['Available agent types', 'The following skills are available'].map((s) => {
      const at = body.indexOf(s);
      return at < 0 ? body.length : at;
    }) as [number, number];
    const about = body.slice(0, Math.min(agents, skills)).trim();
    if (about) this.native.push(segment(tr`Environment and tools loaded on demand`, about));
    if (agents < skills) this.native.push(segment(tr`Subagent list`, body.slice(agents, skills).trim()));
    this.skills.push(...skillsIn(body.slice(skills)));
  }
}

const TEAM = /^mcp__team__/;

/** mine: which additional tools we gave in this turn. */
export function split({ system, tools = [], messages }: Ask, mine: string[]): Group[] {
  const s = new Splitter();
  // The first line is a mark for billing, not a prompt.
  s.system(
    textsOf(system)
      .filter((t) => !t.startsWith('x-anthropic-billing'))
      .join('\n'),
  );
  for (const m of messages) for (const t of textsOf(m.content)) s.message(m.role, t);
  const listed = tools.map((t) => {
    const { name, description = '', ...others } = t;
    const text = Object.keys(others).length
      ? tr`${description}\n\nParameters\n${JSON.stringify(others, null, 2)}`
      : description;
    const own = TEAM.test(name) || mine.includes(name);
    return { own, name: name.replace(TEAM, ''), text, size: sizeOf(JSON.stringify(t)) };
  });
  const known = s.skills.map((k) => ({ ...k, own: OUR_SKILL.test(k.name) }));
  const by = (list: (Segment & { own: boolean })[], own: boolean) =>
    list.filter((x) => x.own === own).sort((a, b) => b.size - a.size);
  const groups: Group[] = [
    { name: tr`Built-in system prompt`, owner: 'agent', list: s.native },
    { name: tr`Built-in tools`, owner: 'agent', list: by(listed, false) },
    { name: tr`Built-in list of skills`, owner: 'agent', list: by(known, false) },
    { name: tr`Role and instructions`, owner: 'Team Harness', list: s.ours },
    { name: tr`Additional tools`, owner: 'Team Harness', list: by(listed, true) },
    { name: tr`Additional skills`, owner: 'Team Harness', list: by(known, true) },
    { name: tr`Team content`, owner: 'team', list: s.team },
    { name: tr`This turn`, owner: 'turn', list: s.turn },
  ];
  return groups.filter((g) => g.list.length);
}
