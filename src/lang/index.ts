// The language of the interface (D-123). The original text in the code is English; other languages live in one table per
// module, zh/<module>.json, keyed by the English text. The whole service runs in one language, fixed when it starts.
import { readdirSync, readFileSync } from 'node:fs';
import { type Language, plural, textIn } from './text.ts';

/** The command sets the variable before anything is loaded (brain/language.ts), and child processes inherit it. */
export const language: Language = process.env.TEAM_HARNESS_LANGUAGE === 'en' ? 'en' : 'zh';

/** The language as browsers and dates expect it. */
export const locale = { en: 'en', zh: 'zh-CN' }[language];

const entries = (file: URL) => Object.entries<string>(JSON.parse(readFileSync(file, 'utf8')));

function tables(dir: URL): Map<string, string> {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  return new Map(files.flatMap((f) => entries(new URL(f, dir))));
}

const table = language === 'en' ? undefined : tables(new URL(`./${language}/`, import.meta.url));

export const { textOf, tr, sentences } = textIn(table);
export { plural, textIn };

/**
 * This module as the browser gets it, with the translations of a single module: the same names, so code for the browser
 * imports it like any other.
 */
export const forBrowser = (module: string): string =>
  `import { plural, textIn } from './text.js';
export { plural };
export const language = '${language}';
export const { textOf, tr, sentences } = textIn(${
    language === 'en'
      ? 'undefined'
      : `new Map(${JSON.stringify(entries(new URL(`./${language}/${module}.json`, import.meta.url)))})`
  });
`;
