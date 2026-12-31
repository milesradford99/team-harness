// All text the service writes for the agent (D-84), including what is only there in some cases. Generated from the code
// by scripts/prompts.ts and put into dist/ when building.
import { readFileSync } from 'node:fs';
import { language } from '../../lang/index.ts';

/** One piece of text: its title, the file it comes from and when it is there. */
export interface Piece {
  title: string;
  from: string;
  when: string;
  text: string;
}

export interface Section {
  name: string;
  /**
   * system: written in the system prompt; tool: one piece per tool, with the tool name as the title. They are kept
   * apart to check that none is missing.
   */
  kind: 'system' | 'rules' | 'turn' | 'tool' | 'skill';
  note: string;
  list: Piece[];
}

/** Not built when run directly from source, so it returns undefined. */
export function readCatalog(): Section[] | undefined {
  try {
    return JSON.parse(readFileSync(new URL(`../../prompts.${language}.json`, import.meta.url), 'utf8')) as Section[];
  } catch {
    return undefined;
  }
}
