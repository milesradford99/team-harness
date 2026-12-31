// English for the demo data: the code has Chinese, and with an English interface each sentence is replaced by its entry
// in demo-en.json; those without one stay.
import { readFileSync } from 'node:fs';
import { language, textIn } from '../../src/lang/index.ts';

const table = (): Record<string, string> =>
  JSON.parse(readFileSync(new URL('./demo-en.json', import.meta.url), 'utf8'));

export const { tr: say } = textIn(language === 'en' ? new Map(Object.entries(table())) : undefined);
