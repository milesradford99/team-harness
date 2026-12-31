// The files of the page (D-96): our own and the ones for encryption, laid out as in the source, so the browser fetches
// them by path without bundling.
// Types are stripped when run directly from source; an installed package already has .js. The browser gets the
// translations of this module only.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { forBrowser, locale, tr } from '../lang/index.ts';
import { CSS } from './style.ts';
import { WIDE } from './style-wide.ts';
import type { DoorSetup } from './wire.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const [JS, HTML, STYLE] = ['text/javascript', 'text/html', 'text/css'].map((t) => `${t}; charset=utf-8`) as [
  string,
  string,
  string,
];

/** Paths inside are changed to what the browser can fetch. */
const script = (text: string) =>
  (EXT === '.ts' ? stripTypeScriptTypes(text) : text)
    .replace(/(['"])(\.{1,2}\/[^'"\n]+)\.ts\1/g, '$1$2.js$1')
    .replaceAll('@noble/ciphers/', '/noble/');

const own = (path: string) => script(readFileSync(join(HERE, `${path}${EXT}`), 'utf8'));

function noble(): [string, string][] {
  const dir = dirname(createRequire(import.meta.url).resolve('@noble/ciphers/chacha.js'));
  return ['chacha', '_arx', '_poly1305', 'utils'].map((n) => [
    `/noble/${n}.js`,
    readFileSync(join(dir, `${n}.js`), 'utf8'),
  ]);
}

// The logo, the same as the icon of the admin console: the straps on both sides are joined by the buckle in the middle.
// Modules do not import each other, so there is a copy here.
const MARK =
  '<rect width="24" height="24" rx="6" fill="#171717"/><path d="M8 6.5v11M16 6.5v11M8 12h1.6M14.4 12H16" stroke="#fff" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="2.4" fill="none" stroke="#fff" stroke-width="2"/>';
const FAVICON = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${MARK}</svg>`)}`;

const page = (scripts: string[]) => `<!DOCTYPE html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<title>${tr`My tasks`}</title>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f3f3f5" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0a0a0b" media="(prefers-color-scheme: dark)">
<meta name="format-detection" content="telephone=no">
<link rel="icon" href="${FAVICON}">
<link rel="stylesheet" href="/style.css">
${scripts.map((s) => `<link rel="modulepreload" href="${s}">`).join('\n')}
</head>
<body>
<div id="app"><div id="side"></div><div id="main"></div><div id="over"></div><div id="say" role="status" hidden></div></div>
<noscript>${tr`Allow JavaScript in the settings of the browser.`}</noscript>
<script type="module" src="/page/main.js"></script>
</body>
</html>
`;

export function pageFiles(): DoorSetup['files'] {
  const parts = readdirSync(join(HERE, 'page'))
    .filter((f) => f.endsWith(EXT) && !f.endsWith(`.test${EXT}`))
    .map((f) => `page/${f.slice(0, -EXT.length)}`);
  const scripts: [string, string][] = [
    ...['seal', ...parts].map((p): [string, string] => [`/${p}.js`, own(p)]),
    ['/lang/text.js', own('../lang/text')],
    ['/lang/index.js', forBrowser('task-page')],
    ...noble(),
  ];
  const all: [string, string, string][] = [
    ['/', HTML, page(scripts.map(([path]) => path))],
    ['/style.css', STYLE, CSS + WIDE],
    ...scripts.map(([path, body]): [string, string, string] => [path, JS, body]),
  ];
  const tagOf = (body: string) => createHash('sha256').update(body).digest('hex').slice(0, 16);
  return Object.fromEntries(all.map(([path, type, body]) => [path, { type, body, tag: tagOf(body) }]));
}
