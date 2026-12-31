// The design principles (docs/design.md) hold in the repository: every principle names its decisions and what
// guarantees it, every decision belongs to a principle, and the principles no other check covers are checked here.
// The functions take text and return the problems they find, so that test/governance/principles.test.ts can try each
// of them on something wrong; checkPrinciples applies them to the repository.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEC_RE, decisions, git, INV_RE, ids, invariants, ROOT, read } from './lib.ts';
import { withoutComments } from './source.ts';

/** What the repository has, for looking up what a principle names. */
interface Known {
  /** One entry per row of the register: its ID and the numbers merged into it. */
  decisions: string[][];
  invariants: string[];
  hasFile: (path: string) => boolean;
}

/** Principles are numbered without gaps, each with a 依据 and a 保证 that exist; no decision is left out. */
export function designProblems(text: string, known: Known): string[] {
  const out: string[] = [];
  const parts = text.split(/^### /m).slice(1);
  const used = new Set<string>();
  parts.forEach((part, i) => {
    const id = `P-${String(i + 1).padStart(2, '0')}`;
    if (!part.startsWith(`${id} `)) out.push(`"${part.split('\n')[0]}" should be numbered ${id}`);
    const line = (name: string) => new RegExp(`^\\*\\*${name}\\*\\*：(.+)$`, 'm').exec(part)?.[1] ?? '';
    const from = ids(line('依据'), DEC_RE);
    if (!from.length) out.push(`${id}: 依据 names no decision`);
    for (const d of from) {
      used.add(d);
      if (!known.decisions.some((row) => row.includes(d))) out.push(`${id}: ${d} does not exist`);
    }
    const by = line('保证').split('、').filter(Boolean);
    if (!by.length) out.push(`${id}: 保证 is empty; name an invariant, a check or a test, or write 评审`);
    for (const one of by) {
      const file = /^`([^`]+)`$/.exec(one)?.[1];
      const there = file ? known.hasFile(file) : one === '评审' || known.invariants.includes(one);
      if (!there) out.push(`${id}: 保证 names ${one}, which does not exist`);
    }
  });
  if (!parts.length) out.push('no principles found; headings should look like "### P-01 …"');
  for (const row of known.decisions)
    if (!row.some((d) => used.has(d))) out.push(`${row[0]} belongs to no principle; add it to the 依据 of one`);
  return out;
}

/** The English version names the same decisions and guarantees under every principle. */
export function translatedDesignProblems(chinese: string, english: string): string[] {
  const named = (text: string) =>
    text.split(/^### /m).map((part) => (part.match(/(?:D|INV|P)-\d+[a-z]?|`[^`]+`/g) ?? []).sort().join(' '));
  const en = named(english);
  return named(chinese).flatMap((names, i) =>
    names === en[i] ? [] : [`part ${i} names something else than the Chinese: ${en[i] ?? 'nothing'}`],
  );
}

/** Documents state what holds, not who decided it when (D-124). Returns the lines that say so. */
export function historyIn(text: string): string[] {
  const day = /(?<![\d-])(?:20\d\d-)?(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?![\d-])/;
  const issue = /(?<![&\w])#\d{2,}\b/;
  return linesWith(text, (l) => (day.test(l) ? 'a date' : issue.test(l) ? 'the number of an issue' : undefined));
}

/** The database only grows, so that an older version can still read it after a rollback (P-30, D-76). */
export const shrinksDatabase = (code: string) =>
  linesWith(code, (l) =>
    /\bDROP\s+(?:TABLE|COLUMN)\b|\bALTER\s+TABLE\s+\S+\s+(?:DROP|RENAME)\b/i.test(l) ? 'removes or renames' : undefined,
  );

/** The core knows neither the chat app nor the code platform (P-17, D-32, D-54). */
export const namesPlatform = (code: string) =>
  linesWith(code, (l) => /feishu|lark|github|gitlab|gitee/i.exec(l)?.[0] ?? /\bSlack\b/.exec(l)?.[0]);

/** Whether to merge is up to people (P-15, D-110): only the table of what needs which permission has the address. */
export const mergesRequests = (code: string) =>
  linesWith(code, (l) => (/\/merge\b/.test(l) ? 'the address for merging' : undefined));

/** Names of home directories used in examples and tests. */
const HOMES = new Set(['team-harness', 'thagent', 'ubuntu', 'user', 'dev', 'me', 'runner', 'team']);
const MAILBOXES = 'gmail|googlemail|outlook|hotmail|live|icloud|yahoo|proton|qq|foxmail|163|126|sina';
const PERSONAL: [what: string, pattern: RegExp][] = [
  ['a personal email address', new RegExp(`[\\w.+-]+@(?:${MAILBOXES})\\.(?:com|cn|me|net)\\b`, 'i')],
  ['a link to an internal session', /claude\.ai\/(?:code\/(?:session|project)|chat)[_/][\w-]{6,}/],
  ['a real user or chat ID of Feishu', /\bo[nuc]_([0-9a-f]{32})\b/],
  ['a GitHub token', /\b(?:gh[pousr]_|github_pat_)(\w{36,})/],
  ['a key of a model service', /\bsk-(?:ant-|proj-)?([\w-]{40,})/],
  ['an AWS key', /\bAKIA(?!IOSFODNN7EXAMPLE)([0-9A-Z]{16})\b/],
  ['a private key', /^[A-Za-z0-9+/]{60,}={0,2}$/],
];

/**
 * Personal data and secrets in a common format (P-37, D-124). Made-up values with few different characters, such as
 * ghp_xxxx…, are fine. The value itself is not returned, because it would end up in logs.
 */
export function personalData(text: string): string[] {
  let inKey = false;
  return linesWith(text, (l) => {
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(l)) inKey = true;
    else if (/-----END /.test(l)) inKey = false;
    for (const [, name = ''] of l.matchAll(/\/(?:home|Users)\/([A-Za-z][\w.-]*)/g))
      if (!HOMES.has(name)) return "someone's home directory";
    for (const [what, pattern] of PERSONAL) {
      const hit = pattern.exec(l);
      if (!hit || (what === 'a private key' && !inKey)) continue;
      if (hit[1] === undefined || new Set(hit[1]).size > 8) return what;
    }
    return undefined;
  });
}

/** Every line look has something to say about, as "line: what". */
function linesWith(text: string, look: (line: string) => string | undefined): string[] {
  return text.split('\n').flatMap((l, i) => {
    const what = look(l);
    return what ? [`${i + 1}: ${what}`] : [];
  });
}

/** Where a rule does not hold, how many lines, and why that is right. A different number of lines fails. */
type Exceptions = Record<string, [lines: number, why: string]>;
const SHRINKS: Exceptions = {
  'src/brain/backup.ts': [1, 'only in the copy that goes into the backup: logins of the task page are left out'],
  'src/session/restored.ts': [1, 'after restoring to an empty directory; the table is built again from the notes'],
  'src/session/schedule-wishes.ts': [2, 'a primary key can only be changed by building the table again; rows are kept'],
};
const PLATFORM: Exceptions = {
  'src/gateway/match.ts': [1, 'a kind of credential in the contract, not a rule about the platform'],
  'src/gateway/verdict.ts': [1, 'the names of request headers that may pass'],
  'src/policy/grants.ts': [1, 'an example in an error message'],
  'src/policy/relations.ts': [1, 'removes IDs that older versions stored'],
  'src/session/front-guide.ts': [2, 'examples in a prompt'],
  'src/session/schedule-guide.ts': [1, 'an example in a prompt'],
  'src/session/schedule-tools.ts': [1, 'an example in an error message'],
  'src/session/waits.ts': [2, 'tells the agent which pull requests can be followed'],
};
const MERGES: Exceptions = {
  'src/gateway/presets.ts': [3, 'lists merging as something the gateway needs a permission for'],
};

/** Lines beyond the registered ones, and registered ones that are gone. */
export function beyond(file: string, found: string[], allowed: Exceptions): string[] {
  const [n, why] = allowed[file] ?? [0, ''];
  if (found.length === n) return [];
  return [
    n
      ? `${file} has ${found.length} such lines instead of the ${n} registered in principles.ts (${why}): ${found.join('; ')}`
      : `${file}:${found.join('; ')}`,
  ];
}

const CORE = /^src\/(?:session|policy|memory)\/|^src\/gateway\/(?:gateway|match|verdict)\.ts$/;
const TIMELESS = /^docs\/(?:(?:design|evidence)(?:\.en)?|(?:decisions|modules|architecture)\/.+)\.md$/;

export function checkPrinciples(fail: (msg: string) => void) {
  const known = {
    decisions: decisions().map((r) => [r['ID'], ...ids(r['含'], DEC_RE)]),
    invariants: invariants().flatMap((r) => ids(r['ID'], INV_RE)),
    hasFile: (path: string) => existsSync(join(ROOT, path)),
  };
  for (const p of designProblems(read('docs/design.md'), known)) fail(`docs/design.md: ${p}`);
  for (const p of translatedDesignProblems(read('docs/design.md'), read('docs/design.en.md')))
    fail(`docs/design.en.md: ${p}`);

  // Files git ignores may hold real settings of this machine; they are never published.
  const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean);
  for (const f of files) {
    if (!existsSync(join(ROOT, f))) continue;
    const bytes = readFileSync(join(ROOT, f));
    if (bytes.includes(0)) continue;
    const text = bytes.toString('utf8');
    for (const p of personalData(text)) fail(`${f}:${p}; use a made-up value (P-37)`);
    if (TIMELESS.test(f)) for (const p of historyIn(text)) fail(`${f}:${p}; state what holds and why (D-124)`);
    if (!/^src\/.+\.ts$/.test(f) || f.endsWith('.test.ts')) continue;
    const code = withoutComments(text);
    for (const p of beyond(f, shrinksDatabase(code), SHRINKS)) fail(`${p}; the database only grows (P-30, D-76)`);
    for (const p of beyond(f, mergesRequests(code), MERGES)) fail(`${p}; the service never merges (P-15, D-110)`);
    if (CORE.test(f))
      for (const p of beyond(f, namesPlatform(code), PLATFORM))
        fail(`${p}; the core knows no chat app or platform (P-17, D-32)`);
  }
}
