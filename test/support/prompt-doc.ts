// Whether every sentence in the prompts and tools an agent actually receives is registered in the list of parts in
// scripts/prompts.ts (D-84).
// The quick layer captures them on this machine to check (test/contracts/prompts.test.ts); every scenario that uses the
// mock model checks again at its end (lab.ts), where there are more cases.
import { catalog } from '../../scripts/prompts.ts';
import { oursIn } from '../../src/brain/index.ts';

const pieces = catalog().flatMap(({ kind, list }) => list.map((p) => ({ ...p, kind })));
/**
 * Every line of the system prompt, with `‹›` matching anything; lines that are entirely filled in do not count, or
 * everything would match.
 */
const LINES = new Set(pieces.flatMap((p) => (p.kind === 'system' ? p.text.split('\n') : [])));
const PATTERNS = [...LINES]
  .filter((l) => l.includes('‹') && l.replace(/‹[^›]*›/g, '').trim())
  .map((l) => new RegExp(`^${l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/‹[^›]*›/g, '.+')}$`));
/** Antigravity turns the headings of the rules into tags: `# Language` arrives as `<Language>` and `</Language>`. */
const heading = (line: string) => line.replace(/^<\/?([A-Z][^<>]*)>$/, '# $1');
const known = (line: string) => LINES.has(heading(line)) || PATTERNS.some((p) => p.test(line));

interface Sent {
  system?: string | { text?: string }[];
  tools?: {
    name: string;
    description?: string;
    input_schema?: { properties?: Record<string, { description?: string }> };
  }[];
}

/** The part we write; the content of the notes index and the instructions of a group are not ours. */
function ours(system: Sent['system'] = ''): string {
  const all = typeof system === 'string' ? system : system.map((b) => b.text ?? '').join('\n');
  const [most = '', last = ''] = all.slice(...oursIn(all)).split(/(?=^# Instructions of this group$)/m);
  const [before] = most.split('\n## Current index\n');
  return `${before}\n${last.replace(/(?<=^<group_instructions>\n)[\s\S]*(?=\n<\/group_instructions>)/m, '')}`;
}

/**
 * Claude Code turns full-width punctuation in tool descriptions into half-width, so both sides are converted before
 * comparing.
 */
const plain = (text: string) => text.normalize('NFKC');
const TOOLS = Map.groupBy(
  pieces.filter((p) => p.kind === 'tool'),
  (p) => p.title,
);

/** Lines and tools in a model request that are not registered. */
export function undocumented(raw: string): string[] {
  const { system, tools = [] } = JSON.parse(raw) as Sent;
  const mine = tools.flatMap((t) => {
    const name = t.name.replace(/^mcp__team__/, '');
    const listed = TOOLS.get(name);
    // The UI component's own instructions, not ours (D-95); tools without a prefix and not on the list come with the
    // agent.
    if (name.startsWith('screen_') || (name === t.name && !listed)) return [];
    if (!listed) return [`tool ${name}`];
    const text = plain(listed.map((p) => p.text).join('\n'));
    const has = (words: string) => text.includes(plain(words));
    const fields = Object.entries(t.input_schema?.properties ?? {});
    return [
      ...(t.description ?? '').split('\n').filter((l) => l && !has(l)),
      ...fields.flatMap(([k, f]) => (f.description && !has(f.description) ? [`${name}.${k}`] : [])),
    ];
  });
  return [
    ...ours(system)
      .split('\n')
      .filter((l) => l.trim() && !known(l)),
    ...mine,
  ];
}
