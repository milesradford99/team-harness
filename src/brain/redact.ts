// Takes what identifies the team out of a text before an agent of another group or the developers of Team Harness read
// it (D-136): names, repositories, addresses and credentials. What is known is replaced first, then whatever looks
// like one of them. Better one mark too many than one name too few.
import type { Secrets } from '../config/index.ts';
import type { AccessHistory } from '../policy/index.ts';

/** Addresses everyone knows say what failed and nothing about the team. Only the host is kept. */
const PUBLIC =
  /^(?:[\w-]+\.)*(?:github\.com|githubusercontent\.com|gitlab\.com|feishu\.cn|larksuite\.com|anthropic\.com|claude\.ai|openai\.com|googleapis\.com|npmjs\.org|pypi\.org|debian\.org|ubuntu\.com|docker\.io)$/i;
const HOST =
  /\b(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+(?:com|cn|net|org|io|dev|ai|co|app|cloud|tech|info|xyz|me|hk|tw|jp|uk|de|local|internal|intranet|lan|corp|home)\b(?::\d+)?/gi;

/** In this order: what comes first may contain what comes later. */
const LOOKS: [RegExp, string | ((found: string) => string)][] = [
  [/-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|$)/g, '[credential]'],
  [/\b(Bearer|Basic|token)\s+[\w.~+/=-]{8,}/gi, '$1 [credential]'],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|glpat|xox[a-z])[-_][\w-]{8,}/g, '[credential]'],
  [/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]+)?/g, '[credential]'],
  [
    /((?:password|passwd|secret|api[-_]?key|access[-_]?token|密码|密钥)["']?\s*[:=：]\s*)["']?[^\s"',;]+/gi,
    '$1[credential]',
  ],
  [/\b[a-z][a-z\d+.-]*:\/\/[^\s"'`<>)\]，。；、）]+/gi, urlOf],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/\b(?:oc|ou|on|om|cli|omt)_[a-z\d]{8,}\b/gi, '[id]'],
  [/\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/gi, '[id]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b(?::\d+)?/g, (ip) => (/^(?:127\.|0\.0\.0\.0)/.test(ip) ? ip : '[address]')],
  [/(?<![\w:])(?:[\da-f]{1,4}:){4,7}[\da-f]{1,4}\b/gi, '[address]'],
  [/(?<![\w.\]])(?:~|\/(?:home|Users|root|srv|data|mnt|opt|var|tmp|private))\/[^\s"'`:，。；、）)]+/g, pathOf],
  [HOST, (host) => (PUBLIC.test(host.replace(/:\d+$/, '')) ? host : '[address]')],
  [/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{24,}\b/gi, '[id]'],
];

function urlOf(url: string): string {
  const [, scheme = '', rest = ''] = /^([a-z\d+.-]+:\/\/)(.*)$/i.exec(url) ?? [];
  const host = (rest.split(/[/?#]/)[0] ?? '').replace(/^.*@/, '');
  return PUBLIC.test(host.replace(/:\d+$/, '')) ? `${scheme}${host}/[path]` : '[address]';
}

/** Where in Team Harness or its packages something happened helps the developers; everything before that does not. */
function pathOf(path: string): string {
  const own = /\/(?:node_modules|team-harness\/versions\/[^/]+)\/.+$/.exec(path)?.[0];
  return `[path]${own ?? ''}`;
}

const MARKS: [RegExp, string][] = [
  [/^bot:/, '[bot]'],
  [/^job:/, '[schedule]'],
  [/^[\w-]+:(?:oc_|dm:)/, '[group]'],
];

interface Known {
  text: string;
  mark: string;
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A name made of letters only counts as a whole word, or "Al" would also be found in "Also". */
function known(list: Known[]): (text: string) => string {
  const marks = new Map(list.map((k) => [k.text.toLowerCase(), k.mark]));
  const words = [...marks.keys()].filter((t) => t.length > 1).sort((a, b) => b.length - a.length);
  if (!words.length) return (text) => text;
  const any = words.map((w) => `${/^\w/.test(w) ? '(?<![\\w])' : ''}${escaped(w)}${/\w$/.test(w) ? '(?![\\w])' : ''}`);
  const find = new RegExp(any.join('|'), 'gi');
  return (text) => text.replace(find, (x) => marks.get(x.toLowerCase()) ?? '[name]');
}

const OWN = 'team-harness';

/** Repositories and systems: the whole name and, if it says enough by itself, the last part. */
const placesOf = (history: AccessHistory): Known[] =>
  history.current().flatMap(({ object, subject }) =>
    [object, subject].flatMap((x) => {
      const name = x.startsWith('res:') && !x.startsWith('res:tools/') ? x.slice('res:'.length) : '';
      const last = name.split('/').at(-1) ?? '';
      const short = name.split('/').slice(-2).join('/');
      if (!name || last === OWN) return [];
      return [name, short, ...(last.length > 3 ? [last] : [])].map((text) => ({ text, mark: '[repository]' }));
    }),
  );

/** Reads what is known once; make a new one for every collection. */
export function redactor(secrets: Pick<Secrets, 'list' | 'get'>, history: AccessHistory): (text: string) => string {
  const values = secrets.list().flatMap(({ name }) => {
    const value = secrets.get(name);
    return value && value.length > 5 ? [value] : [];
  });
  const people = history.known().map(({ key, name }) => ({
    text: name,
    mark: MARKS.find(([kind]) => kind.test(key))?.[1] ?? '[person]',
  }));
  const names = known([...people, ...placesOf(history)]);
  return (text) => {
    const hidden = values.reduce((out, v) => out.replaceAll(v, '[credential]'), text);
    return names(LOOKS.reduce((out, [look, mark]) => out.replace(look, mark as string), hidden));
  };
}
