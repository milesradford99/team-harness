// The catalog (D-79) has three levels: categories, vendors, connections. The names and order of the categories are only
// set here; which vendors there are comes from the declarations in gateway and tools, and this only sorts them.
import type { Category, Connector } from '../../../contracts/index.ts';
import { TEMPLATES } from '../../../gateway/index.ts';
import { sentences, tr } from '../../../lang/index.ts';
import { BUILTINS } from '../../../tools/index.ts';

export const CATEGORIES: [Category, title: string][] = [
  ['chat', tr`Collaboration`],
  ['code', tr`Code platforms`],
  ['cloud', tr`Cloud platforms`],
  ['monitor', tr`Monitoring`],
  ['database', tr`Databases`],
  ['public', tr`Public information`],
  ['internal', tr`Internal systems`],
];

export interface Offer {
  category: Category;
  title: string;
  about: string;
  href: string;
  /** The number in the declaration, for recognizing what is connected already. */
  id?: string;
}

export const titleOf = (c: Connector) => sentences(c.vendor, c.part);

const offers = (all: Record<string, Connector>, at: string): Offer[] =>
  Object.entries(all).map(([id, c]) => ({
    category: c.category,
    title: titleOf(c),
    about: c.about,
    href: `${at}/${id}`,
    id,
  }));

/**
 * Everything that can be added. Code platforms have their own steps, the rest is one form; bots are added on the "Bots"
 * page.
 */
export const OFFERS: Offer[] = [
  {
    category: 'code',
    title: tr`GitHub, GitLab, Gitee`,
    about: tr`Read code, look at pipelines and submit PRs with git, gh and glab.`,
    href: 'guide/code',
  },
  ...offers(TEMPLATES, 'systems/add'),
  ...offers(BUILTINS, 'tools/add'),
];
